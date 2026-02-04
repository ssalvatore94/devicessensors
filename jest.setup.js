global.__DEV__ = true;
global.IS_REACT_ACT_ENVIRONMENT = true;
global.IS_REACT_NATIVE_TEST_ENVIRONMENT = true;

global.performance = global.performance || { now: Date.now };

global.requestAnimationFrame = callback => {
  return setTimeout(() => callback(Date.now()), 0);
};

global.cancelAnimationFrame = id => {
  clearTimeout(id);
};

require('react-native-gesture-handler/jestSetup');
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('react-native-sensors', () => {
  const makeSensor = () => ({
    subscribe: (_onValue, _onError) => ({
      unsubscribe: jest.fn(),
    }),
  });

  const SensorTypes = {
    accelerometer: 'accelerometer',
    gyroscope: 'gyroscope',
    magnetometer: 'magnetometer',
    barometer: 'barometer',
    gravity: 'gravity',
    orientation: 'orientation',
  };

  return {
    accelerometer: makeSensor(),
    gyroscope: makeSensor(),
    magnetometer: makeSensor(),
    barometer: makeSensor(),
    gravity: makeSensor(),
    orientation: makeSensor(),
    SensorTypes,
    setUpdateIntervalForType: jest.fn(),
  };
});

jest.mock('./src/native/MobileSensors', () => {
  const createSubscription = () => ({
    remove: jest.fn(),
  });

  return {
    ANDROID_SENSOR_STRING_TYPE: {
      ACCELEROMETER: 'android.sensor.accelerometer',
      AMBIENT_TEMPERATURE: 'android.sensor.ambient_temperature',
      GRAVITY: 'android.sensor.gravity',
      GYROSCOPE: 'android.sensor.gyroscope',
      LIGHT: 'android.sensor.light',
      LINEAR_ACCELERATION: 'android.sensor.linear_acceleration',
      MAGNETIC_FIELD: 'android.sensor.magnetic_field',
      ORIENTATION: 'android.sensor.orientation',
      PRESSURE: 'android.sensor.pressure',
      PROXIMITY: 'android.sensor.proximity',
      RELATIVE_HUMIDITY: 'android.sensor.relative_humidity',
      ROTATION_VECTOR: 'android.sensor.rotation_vector',
      STEP_COUNTER: 'android.sensor.step_counter',
      TEMPERATURE: 'android.sensor.temperature',
    },
    androidStartByStringType: jest.fn(async () => {}),
    androidStop: jest.fn(async () => {}),
    startLocationUpdates: jest.fn(async () => {}),
    stopLocationUpdates: jest.fn(async () => {}),
    iosStartActivity: jest.fn(async () => {}),
    iosStartAltimeter: jest.fn(async () => {}),
    iosStartPedometer: jest.fn(async () => {}),
    iosStopActivity: jest.fn(async () => {}),
    iosStopAltimeter: jest.fn(async () => {}),
    iosStopPedometer: jest.fn(async () => {}),
    isMobileSensorsAvailable: () => false,
    mobileSensorsEmitter: {
      addListener: jest.fn(() => createSubscription()),
    },
  };
});

jest.mock('react-native-screens', () => {
  const actual = jest.requireActual('react-native-screens');
  return {
    ...actual,
    enableScreens: jest.fn(),
  };
});
