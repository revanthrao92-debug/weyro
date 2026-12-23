import Svg, { Circle, Ellipse, Path, Rect } from 'react-native-svg';
import { palette } from '@/theme';

const LINE = '#1E2329';
const SKIN = '#F1BE9C';
const DARK = '#2A2F36';
const BODY = '#E7EBEF';

/**
 * Driver Go tile: a man in everyday clothes driving a car, seen from the front. Right-hand drive
 * (India), so he sits on the left of the picture. Original drawing (no image licence); his
 * T-shirt uses the theme's highlight colour.
 */
export function DriverIllustration({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" strokeLinejoin="round" strokeLinecap="round">
      {/* Tyres, body, mirrors, headlights, grille */}
      <Rect x={12} y={95} width={14} height={10} rx={3} fill={DARK} />
      <Rect x={94} y={95} width={14} height={10} rx={3} fill={DARK} />
      <Path
        d="M8 98 C7 90 8 84 12 79 L28 30 C30 24 34 21 40 21 L80 21 C86 21 90 24 92 30 L108 79 C112 84 113 90 112 98 Z"
        fill={BODY}
        stroke={LINE}
        strokeWidth={2}
      />
      <Path d="M15 85 C19 83 26 83 30 85 C29 89 19 90 15 88 Z" fill="#FFF6D6" stroke={LINE} strokeWidth={1.2} />
      <Path d="M105 85 C101 83 94 83 90 85 C91 89 101 90 105 88 Z" fill="#FFF6D6" stroke={LINE} strokeWidth={1.2} />
      <Rect x={45} y={86} width={30} height={7} rx={3} fill="#3C434D" stroke={LINE} strokeWidth={1.2} />
      <Path d="M12 72 C6 71 3 74 4 78 C5 81 9 81 13 79 Z" fill="#C9D0D7" stroke={LINE} strokeWidth={1.6} />
      <Path d="M108 72 C114 71 117 74 116 78 C115 81 111 81 107 79 Z" fill="#C9D0D7" stroke={LINE} strokeWidth={1.6} />
      {/* Windscreen and seats */}
      <Path d="M18 77 L32 33 C33 29 36 27 40 27 L80 27 C84 27 87 29 88 33 L102 77 Z" fill="#DCE6EC" stroke={LINE} strokeWidth={1.6} />
      <Rect x={30} y={40} width={30} height={37} rx={8} fill="#3C434D" />
      <Rect x={68} y={44} width={22} height={33} rx={7} fill="#4A525D" />
      <Rect x={72} y={38} width={14} height={9} rx={4} fill="#4A525D" />
      {/* Driver in a T-shirt */}
      <Path d="M28 77 C28 63 35 57 45 57 C55 57 62 63 62 77 Z" fill={palette.accent} stroke={LINE} strokeWidth={1.3} />
      <Path d="M40 57.5 C42 61 48 61 50 57.5" fill="none" stroke={LINE} strokeWidth={1.1} />
      <Rect x={41.5} y={50} width={7} height={8} rx={3} fill="#E2A985" />
      <Ellipse cx={36} cy={43} rx={2.2} ry={3} fill="#E9B28F" stroke={LINE} strokeWidth={0.9} />
      <Ellipse cx={54} cy={43} rx={2.2} ry={3} fill="#E9B28F" stroke={LINE} strokeWidth={0.9} />
      <Ellipse cx={45} cy={43} rx={9.5} ry={11} fill={SKIN} stroke={LINE} strokeWidth={1.3} />
      <Path
        d="M35.5 41 C34.5 32 40 29 46 29.5 C52 30 56 33 54.8 40 C52 36.5 47 35.5 42 36.2 C39.5 36.6 37.5 38.5 35.5 41 Z"
        fill="#26211E"
        stroke={LINE}
        strokeWidth={1}
      />
      <Circle cx={41.4} cy={44} r={1} fill={LINE} />
      <Circle cx={48.6} cy={44} r={1} fill={LINE} />
      <Path d="M42 48.8 C43.8 50.6 46.2 50.6 48 48.8" fill="none" stroke={LINE} strokeWidth={1} />
      {/* Seatbelt, steering wheel, hands */}
      <Path d="M58 58 L37 77" stroke={DARK} strokeWidth={3} />
      <Path d="M30 77 C30 64 60 64 60 77" fill="none" stroke={DARK} strokeWidth={4} />
      <Path d="M45 70 L45 77" stroke={DARK} strokeWidth={3} />
      <Ellipse cx={32} cy={70} rx={3} ry={2.8} fill={SKIN} stroke={LINE} strokeWidth={0.9} />
      <Ellipse cx={58} cy={70} rx={3} ry={2.8} fill={SKIN} stroke={LINE} strokeWidth={0.9} />
      {/* Rear-view mirror, bonnet line, wipers, glass reflections */}
      <Path d="M60 27 L60 31" stroke={LINE} strokeWidth={1.4} />
      <Rect x={53} y={31} width={14} height={5} rx={2} fill="#5B636E" stroke={LINE} strokeWidth={1.2} />
      <Path d="M18 77 L102 77" stroke={LINE} strokeWidth={1.6} />
      <Path d="M30 81 L52 79 M68 79 L90 81" stroke="#5B636E" strokeWidth={1.4} />
      <Path d="M70 73 L84 31 M77 74 L90 36" stroke="#FFFFFF" strokeWidth={2.6} opacity={0.45} />
    </Svg>
  );
}
