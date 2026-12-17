#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:-$HOME/Android/Sdk}"
tools="$PWD/.artifacts/toolchain"
ndk="${ANDROID_NDK_HOME:-$tools/android-ndk-r29}"
if [[ -z "${JAVA_HOME:-}" ]]; then
  if command -v javac >/dev/null; then
    JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
  else
    for jdk in "$HOME"/.gradle/jdks/*21*; do
      if [[ -x "$jdk/bin/javac" ]]; then JAVA_HOME="$jdk"; break; fi
    done
  fi
fi
export JAVA_HOME="${JAVA_HOME:?Set JAVA_HOME to your JDK 21 directory}"
export PATH="$JAVA_HOME/bin:$sdk/build-tools/37.0.0:$tools/go/bin:$PATH"
jar="$sdk/platforms/android-37.0/android.jar"
export GOPATH="$tools/modules" GOCACHE="$tools/cache"
abi="${ABI:-arm64-v8a}"
case "$abi" in
  arm64-v8a) arch=arm64; triple=aarch64 ;;
  x86_64) arch=amd64; triple=x86_64 ;;
  *) echo "Unsupported Android ABI $abi" >&2; exit 1 ;;
esac
export CC="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/$triple-linux-android26-clang"
out="$PWD/.artifacts"
apk="$out/Foldway.apk"
if [[ "$abi" != arm64-v8a ]]; then apk="$out/Foldway-$abi.apk"; fi
case "${FOLDWAY_BUILD:-preview}" in
  preview) ;;
  release)
    : "${FOLDWAY_KEYSTORE:?Set the path to your release keystore}"
    : "${FOLDWAY_KEY_ALIAS:?Set the key alias}"
    : "${FOLDWAY_STORE_PASSWORD:?Set the keystore password}"
    : "${FOLDWAY_KEY_PASSWORD:?Set the signing key password}"
    if [[ ! -r "$FOLDWAY_KEYSTORE" || "$FOLDWAY_KEYSTORE" -ef "$out/android-dev.jks" ]]; then
      echo "A separate readable release keystore is required." >&2
      exit 1
    fi
    apk="${apk%.apk}-release.apk" ;;
  *) echo 'FOLDWAY_BUILD must be preview or release.' >&2; exit 1 ;;
esac
mkdir -p "$out"
build="$(mktemp -d "$out/apk.XXXXXX")"
trap 'rm -rf "$build"' EXIT
mkdir -p "$build"/{classes,dex/lib/$abi,res/drawable}
npm run build
mkdir -p connector/phone/web
find connector/phone/web -type f -delete
cp -a dist/. connector/phone/web/
# Android may restrict /proc/self/auxv. In that case translated ARM64
# processes cannot rely on kernel register emulation. Use baseline ARM64.
# Use an isolated copy of the pinned module for this build only.
modflags=()
if [[ "$arch" == arm64 ]]; then
  (cd connector && go mod download golang.org/x/sys)
  sys="$(cd connector && go list -m -f '{{.Dir}}' golang.org/x/sys)"
  cp -R "$sys" "$build/sys"
  chmod -R u+w "$build/sys"
  src="$build/sys/cpu/cpu_linux_arm64.go"
  grep -q '^[[:space:]]*readARM64Registers()' "$src"
  sed -i 's/^\([[:space:]]*\)readARM64Registers()/\1setMinimalFeatures()/' "$src"
  cp connector/go.mod "$build/android.mod"
  cp connector/go.sum "$build/android.sum"
  (cd connector && go mod edit -modfile="$build/android.mod" -replace="golang.org/x/sys=$build/sys")
  modflags=("-modfile=$build/android.mod")
fi
(cd connector && GOOS=android GOARCH="$arch" CGO_ENABLED=1 go build "${modflags[@]}" -tags ts_omit_logtail -p 5 -buildmode=c-shared -trimpath \
    -ldflags="-s -w -extldflags=-Wl,-z,max-page-size=16384" -o "$build/libconnect.so" ./phone)
mv "$build/libconnect.so" "$build/dex/lib/$abi/"
cp dist/icon-192.png "$build/res/drawable/icon.png"
cp -r android/res/. "$build/res/"
aapt2 compile --dir "$build/res" -o "$build/res.zip"
manifest=android/AndroidManifest.xml
if [[ "${FOLDWAY_BUILD:-preview}" == release ]]; then
  sed 's/-preview"/"/' "$manifest" > "$build/AndroidManifest.xml"
  manifest="$build/AndroidManifest.xml"
fi
aapt2 link -I "$jar" -o "$build/unsigned.apk" --manifest "$manifest" "$build/res.zip"
javac --release 8 -classpath "$jar" -d "$build/classes" android/*.java
d8 --lib "$jar" --min-api 26 --output "$build/dex" "$build"/classes/app/laptopconnect/*.class
(cd "$build/dex" && zip -q -0 -r ../unsigned.apk classes.dex lib)
zipalign -P 16 -f 4 "$build/unsigned.apk" "$build/aligned.apk"
if [[ "${FOLDWAY_BUILD:-preview}" == release ]]; then
  apksigner sign --ks "$FOLDWAY_KEYSTORE" --ks-key-alias "$FOLDWAY_KEY_ALIAS" \
    --ks-pass env:FOLDWAY_STORE_PASSWORD --key-pass env:FOLDWAY_KEY_PASSWORD \
    --out "$apk" "$build/aligned.apk"
else
  key="$out/android-dev.jks"
  if [[ ! -f "$key" ]]; then
    (umask 077; keytool -genkeypair -alias preview -keyalg RSA -keysize 3072 -storepass android -keypass android \
      -keystore "$key" -validity 10000 -dname 'CN=Foldway Local Preview')
  fi
  apksigner sign --ks "$key" --ks-pass pass:android --out "$apk" "$build/aligned.apk"
fi
apksigner verify --verbose "$apk"
zipalign -c -P 16 4 "$apk"
