import { DriverGoBookingScreen } from '@/components/driver-go/DriverGoBookingScreen';
import { withDriverGo } from '@/components/DriverGoGate';

// Hidden while Driver Go is switched off (config/features.ts): opens Home instead.
export default withDriverGo(DriverGoBookingScreen);
