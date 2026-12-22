// Original frame numbers at 24 fps. Each row tracks a single rise and fall
// of the shoulders and shirt, in quarter steps from rest to full inhalation.
// The first and last points are the trim boundaries of the corresponding MP4.
export const breaths = [
  [12, 26, 34, 40, 52, 61, 65, 75, 116],
  [21, 32, 40, 48, 56, 63, 67, 76, 111],
  [5, 22, 30, 40, 56, 72, 77, 85, 117],
  [4, 23, 33, 43, 55, 65, 69, 81, 117],
  [7, 19, 26, 32, 51, 61, 66, 76, 117],
  [14, 31, 37, 45, 62, 72, 76, 80, 110],
] as const

/** Use the presented video frame, never an independent animation timer. */
export function breathScale(stage: number, mediaTime: number) {
  const marks = breaths[stage]
  const frame = marks[0] + mediaTime * 24
  let i = 0
  while (i < 7 && frame > marks[i + 1]) i++
  const t = Math.max(0, Math.min(1, (frame - marks[i]) / (marks[i + 1] - marks[i])))
  // Round both turns, leave the middle of each stroke moving.
  const x = i + (i % 4 === 0 ? t * t * (2 - t) : i % 4 === 3 ? t * (1 + t - t * t) : t)
  return 0.97 + 0.015 * Math.abs(x - 4)
}

export const loadFrames = 12
export const swingFrames = 30
// Frame 22 of the edited swing = source frame 58, bat through the zone.
export const contactFrame = 22

export function loadCell(position: number) {
  const at = Math.min(5 * loadFrames - 1, Math.max(0, Math.floor(position * loadFrames)))
  return { sheet: Math.floor(at / loadFrames), cell: at % loadFrames }
}
