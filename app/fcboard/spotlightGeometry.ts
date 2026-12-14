const menuWidth = 100;
const gap = 12;

export const spotlightMenu = (
  x: number,
  y: number,
  radius: number,
  width: number,
  height: number,
) => {
  const left = x + radius + gap;
  const top = Math.max(4, Math.min(height - 228, y - 87));
  return {
    x: left,
    y: top,
    resizeX: left + 3,
    resizeY: Math.min(height - 44, top + 178),
    popupLeft: left + menuWidth + 230 > width,
  };
};

export const keepSpotlightVisible = <
  T extends { x: number; y: number; radius: number; halfHeight: number },
>(
  state: T,
  width: number,
  height: number,
): T => {
  const overflow = (size: number) => Math.min(size / 3, Math.max(0, size - 80));
  const right = width - menuWidth - gap - 8;
  const vertical = overflow(state.halfHeight * 2);
  return {
    ...state,
    radius: Math.min(state.radius, Math.max(48, right / 2)),
    x: Math.min(
      right - Math.min(state.radius, Math.max(48, right / 2)),
      Math.max(state.radius - overflow(state.radius * 2), state.x),
    ),
    y: Math.max(
      state.halfHeight - vertical,
      Math.min(height - state.halfHeight + vertical, state.y),
    ),
  };
};

/** The original fivePoints path is a closed pentagram, not a ten-vertex approximation. */
export const spotlightStar = (
  radius: number,
  halfHeight: number,
  outer: boolean,
) => {
  const size = radius * 2 + (outer ? 20 : -20);
  const top = -halfHeight + (outer ? 0 : 20);
  const horizontal = size * Math.sin(Math.PI / 10);
  const bottom = top + size * Math.cos(Math.PI / 10);
  const middle = top + Math.sqrt((horizontal * 2) ** 2 - (size / 2) ** 2);
  return [
    [0, top],
    [-horizontal, bottom],
    [size / 2, middle],
    [-size / 2, middle],
    [horizontal, bottom],
    [0, top],
  ]
    .map((point) => point.join(","))
    .join(" ");
};
