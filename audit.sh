#!/usr/bin/env bash
# Checks the seven defects from the last audit. Run at the repo root.
set -uo pipefail
fail=0
ok(){ printf '  ok    %s\n' "$1"; }
bad(){ printf '  FAIL  %s\n' "$1"; fail=$((fail+1)); }
has(){ grep -qE "$2" "$1" 2>/dev/null && ok "$3" || bad "$3"; }
not(){ grep -qE "$2" "$1" 2>/dev/null && bad "$3" || ok "$3"; }

echo "== 1. imei-flow.test.js is not a tautology =="
has test/imei-flow.test.js 'completeImei' "test exercises completeImei"
not test/imei-flow.test.js "typeof 'invalid'" "typeof-'invalid' assertion gone"

echo "== 2. CI uses the committed wrapper =="
not .github/workflows/ci.yml 'gradle wrapper' "wrapper step removed"
has .github/workflows/ci.yml 'working-directory: android' "gradle runs in android/"
has .github/workflows/ci.yml 'setup-java' "JDK provisioned"
has android/gradle/wrapper/gradle-wrapper.properties 'gradle-8\.7-bin\.zip' "wrapper still pins 8.7"

echo "== 3. locate returns coordinates when the fix is held =="
has app.js 'held: true' "held branch returns a ping"
has app.js 'ORDER BY ts DESC LIMIT 1' "latest ping looked up"

echo "== 4. replay can resume =="
not public/history.js '\|\| \(playing && step' "short-circuit handler gone"
has public/history.js 'if \(playing\) step' "resume calls step"

echo "== 5. denying notifications does not block background =="
not android/app/src/main/java/ai/venice/tracker/MainActivity.kt 'results\.all' "all-or-nothing grant check gone"

echo "== 6. IMEI re-read after the grant =="
has android/app/src/main/java/ai/venice/tracker/MainActivity.kt 'refreshImei' "detection retried on grant"

echo "== 7. 401 is not swallowed =="
has android/app/src/main/java/ai/venice/tracker/TrackerService.kt 'r\.code == 401' "401 branch present"
has android/app/src/main/java/ai/venice/tracker/TrackerService.kt 'authFailed' "auth state tracked"

echo "== 8. release can be signed =="
has android/app/build.gradle 'signingConfig' "signingConfig present"

echo
if [ "$fail" -eq 0 ]; then echo "all clear"; else echo "$fail item(s) still open"; fi
exit "$fail"