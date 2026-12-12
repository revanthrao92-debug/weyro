import type { ComponentType } from 'react';
import { Redirect } from 'expo-router';
import { FEATURES } from '@/config/features';

/** Route wrapper: a Driver Go screen opened by link while the feature is off goes to Home instead. */
export function withDriverGo<P extends object>(Screen: ComponentType<P>) {
  return function DriverGoRoute(props: P) {
    return FEATURES.driverGo ? <Screen {...props} /> : <Redirect href="/" />;
  };
}
