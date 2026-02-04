#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(MobileSensors, RCTEventEmitter)

RCT_EXTERN_METHOD(startPedometer)
RCT_EXTERN_METHOD(stopPedometer)

RCT_EXTERN_METHOD(startAltimeter)
RCT_EXTERN_METHOD(stopAltimeter)

RCT_EXTERN_METHOD(startActivity)
RCT_EXTERN_METHOD(stopActivity)

RCT_EXTERN_METHOD(startLocation)
RCT_EXTERN_METHOD(stopLocation)

RCT_EXTERN_METHOD(startMicrophone:(nonnull NSNumber *)sampleRateHz)
RCT_EXTERN_METHOD(stopMicrophone)

@end
