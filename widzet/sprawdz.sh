#!/bin/sh
# Type-checks the widget source against the macOS SDK (no signing, no install).
# Call: `sh widzet/sprawdz.sh`. Needs Xcode. Output: nothing and exit 0 when it compiles.
cd "$(dirname "$0")" && xcrun swiftc -typecheck -parse-as-library -sdk "$(xcrun --show-sdk-path)" -target arm64-apple-macosx14.0 CogniFlyWidget.swift
