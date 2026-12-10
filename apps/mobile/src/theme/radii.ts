/**
 * Weyro theme — corner radii.
 * Nearly square everywhere: content sits in open rows separated by hairlines, not in rounded
 * boxes. Only things that must look tappable (buttons, inputs, chips) keep a shape.
 */

export const radii = {
  sm: 2, // chips, small tags
  md: 4, // buttons, inputs
  lg: 4, // the few remaining panels (map, modal, photo frame)
  pill: 999, // avatars and circular controls only
} as const;

export type RadiusToken = keyof typeof radii;

export default radii;
