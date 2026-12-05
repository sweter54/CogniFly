# CogniFly: adresy firm z serwisu, nie z aplikacji

Data: 2026-12-05. Zlecenie Michała: „aplikacja ma w pełni działać per dane
użytkownika z serwisu; szukaj takich wpisanych na sztywno wartości i luk”.

## 1. Cele

- Osoba należąca do kilku firm pracuje w każdej z nich bez przebudowy
  aplikacji: zadania, licencja i **pliki** (Heartwood) każdej firmy działają
  z tego, co mówi serwis o tej osobie.
- Aplikacja nie zna z góry żadnej firmy ani jej serwerów. Zna tylko adresy
  wejścia (patrz „Zostaje wbudowane”).
- Poznamy, że się udało, gdy: (a) po wyborze firmy `pilot-ksiegowosc`
  zakładka „Pliki” łączy się z serwerem plików tej firmy, nie z serwerem
  `pilot`; (b) w kodzie aplikacji nie ma nazwy żadnej firmy ani adresu
  serwera firmy; (c) firma bez skonfigurowanych plików pokazuje jasny
  komunikat, a reszta aplikacji działa.

## 2. Wyniki przeglądu (co jest na sztywno)

| Miejsce | Wartość | Ocena |
|---|---|---|
| `config.ts` `company` | `'pilot'` jako firma domyślna | luka: aplikacja zgaduje firmę, zamiast czekać na `GET /ja` |
| `config.ts` `heartwoodUrl`, `heartwoodWsUrl` | serwer plików firmy `pilot` | luka: dla każdej innej firmy pliki odpowiadają 403 („zgłasza się jako firma pilot”) |
| `config.ts` `apiUrl`, `clientId`, `region` | wejście do CogniFly i logowanie (Cognito) | zostaje: trzeba je znać, zanim serwis cokolwiek powie |
| `config.ts` `identityUrl` | Platforma Identity (licencje) | zostaje: jeden adres na środowisko, potrzebny przed `GET /ja` |
| `config.ts` `cdcHost` | jedyny host, do którego idzie token jako do CDC | zostaje: to granica bezpieczeństwa (spec §3.2), nie wygoda |
| `serwer`: `HEARTWOOD_INT_URL` | jeden serwer plików dla wszystkich firm | luka: trasa `GET /zadania/{id}/pliki` i strumień stanu pracy; naprawiona w 5b (powiadomienia o plikach nigdy od niej nie zależały) |
| `wtyczka`: region `eu-central-1` jako domyślny | brak flagi `--region` | drobne, zostaje |

## 3. Wymagania (tylko to, co wynika z celów)

1. `GET /ja` zwraca przy każdej firmie osoby adres jej serwera plików
   (`heartwood: { url, wsUrl }`), gdy jest skonfigurowany; gdy nie, pole
   jest pominięte.
2. Adres siedzi w SSM `/cognifly/<etap>/heartwood/<firma>` jako JSON
   `{"url":"https://…","wsUrl":"wss://…"}`, obok istniejącej flagi trybu
   zadań.
3. Aplikacja uruchamia demona plików z adresem **aktywnej firmy** i
   restartuje go przy zmianie firmy (klucz restartu już zawiera firmę).
4. Firma bez adresu: pliki wyłączone z komunikatem „Pliki tej firmy nie są
   jeszcze włączone.”; nic innego się nie psuje.
5. Aplikacja nie ma firmy domyślnej: bez zapisanego wyboru czeka na
   `GET /ja` (jedna firma → wybrana, kilka → wybór).
6. Z `DEFAULT_CONFIG` znikają `company`, `heartwoodUrl`, `heartwoodWsUrl`.

## 4. Najprostsze rozwiązanie

Serwer czyta parametr SSM dla każdej firmy (z krótką pamięcią podręczną,
jak flaga trybu) i dokłada `heartwood` do wpisu firmy w `GET /ja`. Aplikacja
bierze adres z wpisu aktywnej firmy. Dodawanie firmy = jedno
`aws ssm put-parameter`.

## 5. Jak to wybuchnie i co z tym robimy

1. **Serwis (lub błąd w SSM) podaje obcy adres → token wycieka do obcego
   hosta.** Aplikacja przyjmuje adres tylko gdy `url` to `https` na hoście
   `*.execute-api.<region>.amazonaws.com` (region budowy), a `wsUrl` to
   `wss` na takim samym hoście; inaczej traktuje jak brak adresu.
2. **`url` jednej firmy sparowany z `wsUrl` innej.** Oba adresy leżą w
   jednym parametrze JSON jednej firmy, więc tak się nie zdarzy przy
   zwykłej obsłudze. Aplikacja tego nie sprawdza (nie ma jak ustalić, który
   host należy do której firmy). *Świadomie zostawione.*
3. **Błąd odczytu SSM.** Jak przy trybie: wpis firmy dostaje brak adresu,
   błąd idzie do logu bez wartości; `GET /ja` nie pada.
4. **Nowa aplikacja przed nowym serwerem.** Pliki wszystkich firm byłyby
   wyłączone. Kolejność wdrożenia: najpierw serwer i parametry SSM dla
   istniejących firm, dopiero potem aplikacja. Stara aplikacja ignoruje
   nowe pole, więc nic jej nie psuje.
5. **Zmiana firmy w locie.** Demon restartuje się z adresem nowej firmy;
   widok plików poprzedniej firmy nie może zostać na ekranie (test).
6. **Zapomniany parametr dla nowej firmy.** Komunikat z punktu 4 wymagań
   mówi to wprost; dopisujemy krok do `docs/heartwood.md`.
7. **Pamięć podręczna 30 s po zmianie parametru.** Akceptowane, jak przy
   trybie zadań.
8. **Serwerowa strona plików (jeden `HEARTWOOD_INT_URL` na wszystkich).**
   Naprawiona w 5b: serwer wybiera Heartwood firmy z mapy `HEARTWOOD_INT`.

## 5a. Doprecyzowania (po odczycie zwrotnym)

- **Walidacja adresu:** host `url` i `wsUrl` musi pasować do wzorca
  `<id>.execute-api.<region>.amazonaws.com`, gdzie `<region>` to pole
  `region` z `config.ts` (to samo, którego używa logowanie). Hosty `url` i
  `wsUrl` mogą się różnić (to dwa różne API Gateway). Własna domena lub
  inny region = zmiana aplikacji (nowe wydanie), świadomie.
- **Serwer i zły JSON w SSM:** serwer sprawdza kształt (`url` zaczyna się od
  `https://`, `wsUrl` od `wss://`, oba niepuste teksty). Błąd parsowania
  lub kształtu = brak adresu + wpis w logu bez wartości, tak jak błąd
  odczytu. To pokrywa też ręczną pomyłkę przy wpisie.
- **Komunikat:** jeden dla wszystkich przyczyn („Pliki tej firmy nie są
  jeszcze włączone.”); przyczyna (brak / odrzucony host) idzie do logu
  aplikacji. Osoba nie ma jak jej naprawić, naprawia operator.
- **Zapisany wybór firmy:** zapisany `pilot` (lub inna firma) zostaje, jeśli
  osoba do niej należy; w przeciwnym razie działa dotychczasowa reguła
  (jedna firma → przełączenie, kilka → wybór). Zmienia się tylko świeża
  instalacja bez zapisu: czeka na `GET /ja` bez powiadomienia o „utracie”
  firmy.
- **`GET /ja` niedostępny bez zapisanego wyboru:** dotychczasowy panel
  „Brak połączenia” (nic nie jest ładowane do czasu odpowiedzi).
- **Osoba bez firm w `GET /ja`:** bez zmian względem dziś (aplikacja nic
  nie pokazuje poza stanem pustym).
- **Cel (b):** „nie ma nazwy firmy ani adresu” dotyczy kodu produkcyjnego
  aplikacji i serwera, nie testów, przykładów w komentarzach i dokumentacji.
- **Operator:** wpis w SSM dla istniejących firm (`pilot`, `pilot-ksiegowosc`,
  `pilot-bearly`) robię ja przy wdrożeniu po Twoim „tak”; adresy biorę z
  API Gateway (`aws apigatewayv2 get-apis`). Kolejność sprawdzam
  odczytem `GET /ja` przed instalacją aplikacji. Nowa firma = wpis w
  `docs/heartwood.md`.
- **Flaga trybu leży w tym samym prefiksie:** `/cognifly/<etap>/zadania-w-cdc/<firma>`;
  adres w `/cognifly/<etap>/heartwood/<firma>`. Uprawnienie Lambdy
  dostaje oba prefiksy.
- **Serwerowa strona plików:** patrz 5b (per firma). Powiadomienia o
  plikach przychodzą ze szyny zdarzeń z polem `org` i nigdy nie zależały od
  jednego adresu. Znane, teoretyczne: `org` w zdarzeniu nie jest
  porównywane z nadawcą (wszystkie stosy należą do operatora).
- **403 mimo poprawnego adresu:** obsługa istniejąca (kod błędu demona
  pokazany jako tekst w zakładce); nie dokładamy nic nowego.

## 5b. Rozszerzenie (decyzja Michała: „od razu per organizacja”)

Zamiast zostawiać serwerowy `HEARTWOOD_INT_URL` jako lukę, robimy też:

- Serwer: kontekst CDK `heartwood` to mapa firma → `{intUrl, intApiArn}`;
  env `HEARTWOOD_INT` (firma → adres); `GET /zadania/{id}/pliki` i strumień
  stanu pracy wybierają Heartwood firmy. Firma spoza mapy: 503
  `PLIKI_WYLACZONE` / pominięcie z logiem; nigdy cudzy serwer. Prawo Invoke
  tylko na API firm z mapy.
- Aplikacja: katalog synchronizacji jest per firma:
  `<folder pracy>/Pliki/<firma>` (wcześniej jeden wspólny `Pliki`, co mieszałoby
  pliki i stan demona przy zmianie firmy). Ustawienia → „Pliki firm” pokazują
  dla każdej firmy host serwera plików i jej folder.
- Przegląd (opus) poprawił: wykluczenie z gita obejmuje cały katalog
  `Pliki` (nie tylko pierwszą firmę), adres z `\\`, `@`, `%` jest odrzucany,
  zmiana samego `wsUrl` restartuje demon, firma o identyfikatorze, którego
  aplikacja nie przyjmie, jest pomijana. Znane i zostawione: ścieżka gniazda
  jest dłuższa o nazwę firmy (limit 103 znaków; przy długiej nazwie firmy lub
  folderu pracy plik tej firmy się wyłączy z komunikatem `ROOT_TOO_LONG`).
- Skutek dla istniejących danych: pliki `pilot` zsynchronizowane wcześniej do
  `<folder pracy>/Pliki` zostają tam (stary stan), a nowy folder
  `Pliki/pilot` synchronizuje się od nowa z serwera. Niewysłane zmiany ze
  starego folderu trzeba wysłać przed aktualizacją aplikacji.

## 6. Zostaje wbudowane (i dlaczego)

`apiUrl`, `clientId`, `region`, `identityUrl` (wejście, bez którego nie da
się zapytać serwisu) oraz `cdcHost` (granica, do której wolno wysłać
token). Zmiana któregokolwiek = nowe wydanie aplikacji.

## 7. Poza zakresem

Przeniesienie `identityUrl` i
`cdcHost` do serwisu, wtyczka.
