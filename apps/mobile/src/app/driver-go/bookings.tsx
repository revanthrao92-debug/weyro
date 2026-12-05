import { DriverGoBookingsScreen } from '@/components/driver-go/DriverGoBookingsScreen';
import { withDriverGo } from '@/components/DriverGoGate';

// Hidden while Driver Go is switched off (config/features.ts): opens Home instead.
export default withDriverGo(DriverGoBookingsScreen);
