import React from 'react'
import { StatusBar, useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { NavigationContainer } from '@react-navigation/native'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { enableScreens } from 'react-native-screens'
import { Platform } from 'react-native'

import { LegacyScreen } from './src/screens/LegacyScreen'
import { PlatformSensorsScreen } from './src/screens/PlatformSensorsScreen'

enableScreens()

type RootTabsParamList = {
  Legacy: undefined
  Platform: undefined
}

const Tab = createBottomTabNavigator<RootTabsParamList>()

export default function App() {
  const isDarkMode = useColorScheme() === 'dark'
  const platformLabel = Platform.OS === 'android' ? 'Android' : 'iOS'

  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
        <NavigationContainer>
          <Tab.Navigator
            screenOptions={{
              headerTitleAlign: 'center',
            }}
          >
            <Tab.Screen name="Legacy" component={LegacyScreen} />
            <Tab.Screen
              name="Platform"
              component={PlatformSensorsScreen}
              options={{ title: platformLabel }}
            />
          </Tab.Navigator>
        </NavigationContainer>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  )
}
