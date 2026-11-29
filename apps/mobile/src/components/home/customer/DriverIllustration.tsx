import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { palette } from '@/theme';

const SKIN = '#D9A07A';
const SKIN_SHADE = '#C98B62';
const INK = '#1E2126';
const WHEEL = '#2A2E35';

/** Driver Go tile: a friendly illustrated driver in the app's highlight colour (drawn here, no licence). */
export function DriverIllustration({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120">
      <Defs>
        <LinearGradient id="driver-shirt" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={palette.accent} />
          <Stop offset="1" stopColor={palette.accent} stopOpacity={0.82} />
        </LinearGradient>
      </Defs>
      {/* Body */}
      <Path d="M28 110 C28 86 40 74 60 74 C80 74 92 86 92 110 Z" fill="url(#driver-shirt)" />
      <Path d="M51 75 L60 86 L69 75 Z" fill="#FFFFFF" />
      <Rect x={54} y={62} width={12} height={13} rx={4} fill={SKIN_SHADE} />
      {/* Head */}
      <Ellipse cx={60} cy={48} rx={15} ry={17} fill={SKIN} />
      <Ellipse cx={45} cy={50} rx={3} ry={4.5} fill={SKIN_SHADE} />
      <Ellipse cx={75} cy={50} rx={3} ry={4.5} fill={SKIN_SHADE} />
      {/* Driver's cap */}
      <Path d="M43 40 C43 26 77 26 77 40 Z" fill={INK} />
      <Rect x={42} y={37} width={36} height={5} rx={2.5} fill={palette.accent} />
      <Path d="M44 41.5 C50 47 70 47 76 41.5 Z" fill="#111214" />
      {/* Face */}
      <Circle cx={54} cy={50} r={1.9} fill={INK} />
      <Circle cx={66} cy={50} r={1.9} fill={INK} />
      <Path d="M54 57 C57 60.5 63 60.5 66 57" stroke="#7A4A2E" strokeWidth={1.8} fill="none" strokeLinecap="round" />
      <Path d="M51 45.5 L56 45 M64 45 L69 45.5" stroke="#3A2A20" strokeWidth={1.5} strokeLinecap="round" />
      {/* Arms */}
      <Path d="M34 96 C36 88 41 84 46 84 L47 93 Z" fill={palette.accent} />
      <Path d="M86 96 C84 88 79 84 74 84 L73 93 Z" fill={palette.accent} />
      {/* Steering wheel */}
      <Circle cx={60} cy={97} r={19} fill="none" stroke={WHEEL} strokeWidth={5.5} />
      <Circle cx={60} cy={97} r={5} fill={WHEEL} />
      <Path d="M42 95 L55 97 M65 97 L78 95 M60 102 L60 114" stroke={WHEEL} strokeWidth={5} strokeLinecap="round" />
      {/* Hands on the wheel */}
      <Circle cx={42} cy={90} r={5} fill={SKIN} />
      <Circle cx={78} cy={90} r={5} fill={SKIN} />
    </Svg>
  );
}
