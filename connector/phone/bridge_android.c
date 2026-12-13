#include <jni.h>
#include <stdlib.h>
#include "_cgo_export.h"

JNIEXPORT jstring JNICALL Java_app_laptopconnect_MainActivity_startClient(JNIEnv *env,jclass cls,jstring raw) {
 const char* dir=(*env)->GetStringUTFChars(env,raw,NULL);
 char *value=StartClient((char*)dir);
 (*env)->ReleaseStringUTFChars(env,raw,dir);
 jstring result=(*env)->NewStringUTF(env,value);
 free(value);
 return result;
}
JNIEXPORT void JNICALL Java_app_laptopconnect_MainActivity_updateNetwork(JNIEnv *env,jclass cls,jstring raw) {
 const char* data=(*env)->GetStringUTFChars(env,raw,NULL);
 UpdateNetwork((char*)data);
 (*env)->ReleaseStringUTFChars(env,raw,data);
}
