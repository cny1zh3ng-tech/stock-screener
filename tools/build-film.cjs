// Optional rebuild. Run node tools/build-film.cjs <directory of the 12 edited clips>.
// The generated files are checked in. The app needs neither FFmpeg nor the source clips.
const fs = require('node:fs')
const { execFileSync: run } = require('node:child_process')
const path = require('node:path')
const ff = process.env.FFMPEG || 'ffmpeg'
if (!process.argv[2]) throw Error('Provide the clip directory')
const dir = path.resolve(process.argv[2])
const names = [
  ...Array.from({ length: 6 }, (_, i) => '呼吸' + (i + 1)),
  '接球手持棒静止_即梦 Seedance 2.0 Fast VIP_即梦 Seedance 2.6 Flash_4s',
  '连接23',
  '连接34',
  '连接45',
  '连接56',
  '最终挥棒',
].map((stem) => path.join(dir, stem + '_无水印版.mp4'))
for (const file of names) fs.accessSync(file, fs.constants.R_OK)
const clip = (i, args) =>
  run(ff, ['-loglevel', 'error', '-i', names[i], '-an', ...args], { maxBuffer: 128 * 1024 * 1024 })
const dst = path.resolve(__dirname, '../src/ui/hitting/film') + '/'
fs.mkdirSync(dst, { recursive: true })
const ranges = [
  [12, 116],
  [21, 111],
  [5, 117],
  [4, 117],
  [7, 117],
  [14, 110],
]
const loads = [
  [1, 5, 10, 14, 17, 21, 25, 29, 35, 48, 62, 86],
  [3, 12, 22, 32, 42, 52, 62, 71, 79, 85, 90, 94],
  [7, 12, 16, 20, 24, 28, 33, 40, 49, 55, 62, 75],
  [5, 24, 32, 34, 36, 38, 41, 44, 48, 52, 57, 62],
  [1, 5, 10, 16, 23, 30, 37, 44, 52, 60, 68, 79],
  [
    1, 8, 14, 21, 26, 30, 34, 37, 40, 42, 44, 46, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62, 65,
    68, 72, 78,
  ],
]
for (let [i, [start, end]] of ranges.entries()) {
  const name = dst + 'idle-' + (i + 1)
  // Dissolve the last 4 nearly stationary frames into the settled rest pose.
  const base = 'scale=792:720:flags=lanczos,format=yuv420p',
    size = 792 * 720 * 1.5
  const frames = clip(i, [
    '-vf',
    'trim=start_frame=' + start + ':end_frame=' + end + ',' + base,
    '-vsync',
    '0',
    '-f',
    'rawvideo',
    '-',
  ])
  if (frames.length !== (end - start) * size) throw Error('length')
  for (let j = 0; j < 4; j++)
    for (let x = 0; x < size; x++) {
      const p = frames.length - (4 - j) * size + x
      frames[p] = Math.round(frames[p] + ((frames[x] - frames[p]) * (j + 1)) / 5)
    }
  run(
    ff,
    [
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-s',
      '792x720',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '24',
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-crf',
      '18',
      '-preset',
      'fast',
      '-movflags',
      '+faststart',
      '-y',
      name + '.mp4',
    ],
    { input: frames },
  )
  run(ff, [
    '-loglevel',
    'error',
    '-i',
    name + '.mp4',
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    '90',
    '-y',
    name + '.webp',
  ])
  console.log(i, fs.statSync(name + '.mp4').size)
}
for (let [j, idx] of loads.entries()) {
  let swing = j === 5,
    select = idx.map((n) => 'eq(n\\,' + n + ')').join('+')
  let filter =
    'select=' +
    select +
    ',scale=' +
    (swing ? '616:560' : '550:500') +
    ':flags=lanczos,tile=' +
    (swing ? '5x6' : '4x3')
  let name = dst + (swing ? 'swing' : 'load-' + (j + 1)) + '.webp'
  clip(j + 6, ['-vf', filter, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '84', '-y', name])
  console.log(name, fs.statSync(name).size)
}
