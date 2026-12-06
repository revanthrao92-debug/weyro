import { DriverBookingScreen } from '@/components/driver/DriverBookingScreen';
import { withDriverGo } from '@/components/DriverGoGate';

// Hidden while Driver Go is switched off (config/features.ts): opens Home instead.
export default withDriverGo(DriverBookingScreen);
