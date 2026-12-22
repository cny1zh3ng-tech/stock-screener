// Render the PWA sizes from the vector mark. Optional developer dependency: sharp.
const sharp = require('sharp')
const path = require('node:path')
const root = path.resolve(__dirname, '../public')
async function render(name, size, inset=0) {
  const width = size-2*inset
  await sharp(path.join(root, 'favicon.svg'))
    .resize(width, width)
    .flatten({background:'#fff'})
    .extend({top:inset, bottom:inset, left:inset, right:inset, background:'#fff'})
    .png().toFile(path.join(root, name+'.png'))
}
Promise.all([
  render('apple-touch-icon',180),
  render('icons/icon-192',192),
  render('icons/icon-512',512),
  render('icons/icon-maskable-512',512,34)
]).catch(e=>{console.error(e); process.exitCode=1})
