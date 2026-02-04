module.exports = {
  preset: 'react-native',
  setupFiles: ['<rootDir>/jest.setup.js'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-navigation|@react-native-async-storage|react-native-gesture-handler|react-native-screens|react-native-sensors)(/|$)|\\.pnpm/[^/]+/node_modules/((jest-)?react-native|@react-native(-community)?|@react-navigation|@react-native-async-storage|react-native-gesture-handler|react-native-screens|react-native-sensors)(/|$))',
  ],
};
