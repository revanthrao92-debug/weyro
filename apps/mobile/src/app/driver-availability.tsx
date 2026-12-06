import { DriverAvailabilityScreen } from '@/components/driver/DriverAvailabilityScreen';
import { withDriverGo } from '@/components/DriverGoGate';

// Hidden while Driver Go is switched off (config/features.ts): opens Home instead.
export default withDriverGo(DriverAvailabilityScreen);
