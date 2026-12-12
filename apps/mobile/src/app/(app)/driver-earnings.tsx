import { DriverEarningsScreen } from '@/components/driver/DriverEarningsScreen';
import { withDriverGo } from '@/components/DriverGoGate';

// Hidden while Driver Go is switched off (config/features.ts): opens Home instead.
export default withDriverGo(DriverEarningsScreen);
