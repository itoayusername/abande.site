#!/bin/sh
# Builds TapTalk.apk with Ubuntu/Debian packages:
#   apt-get install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk
set -e
cd "$(dirname "$0")"
JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
rm -rf build; mkdir -p build/classes
javac -nowarn --release 8 -classpath "$JAR" -d build/classes src/app/taptalk/*.java
dalvik-exchange --dex --min-sdk-version=24 --output=build/classes.dex build/classes
aapt package -f -M AndroidManifest.xml -S res -A ../web -I "$JAR" -F build/unsigned.apk
(cd build && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f 4 build/unsigned.apk build/aligned.apk
# Keep this keystore: updates only install over the old app if signed with the same key.
[ -f taptalk.keystore ] || keytool -genkeypair -keystore taptalk.keystore -storepass taptalk -keypass taptalk \
  -alias taptalk -keyalg RSA -keysize 2048 -validity 10000 -dname CN=TapTalk
apksigner sign --ks taptalk.keystore --ks-pass pass:taptalk --out build/TapTalk.apk build/aligned.apk
apksigner verify build/TapTalk.apk
echo "Built android/build/TapTalk.apk"
