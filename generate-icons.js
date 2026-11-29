const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

async function generateIcons() {
  const svgPath = path.join(__dirname, 'images/o.svg');
  const faviconPath = path.join(__dirname, 'favicon.png');
  const previewPath = path.join(__dirname, 'preview.png');
  const ogImagePath = path.join(__dirname, 'og-image.png');
  const homeScreenIconSizes = [
    { size: 180, filename: 'apple-touch-icon.png' },
    { size: 192, filename: 'icon-192.png' },
    { size: 512, filename: 'icon-512.png' }
  ];

  try {
    if (!fs.existsSync(faviconPath)) {
      await sharp(svgPath)
        .resize(32, 32)
        .png()
        .toFile(faviconPath);
      console.log('✓ Generated favicon.png (32x32)');
    } else {
      console.log('✓ Preserved existing favicon.png');
    }

    // Generate preview icon (256x256)
    await sharp(svgPath)
      .resize(256, 256)
      .png()
      .toFile(previewPath);
    console.log('✓ Generated preview.png (256x256)');

    for (const { size, filename } of homeScreenIconSizes) {
      await sharp(svgPath)
        .resize(size, size, { fit: 'contain', background: '#fff' })
        .flatten({ background: '#fff' })
        .png()
        .toFile(path.join(__dirname, filename));
      console.log(`✓ Generated ${filename} (${size}x${size})`);
    }

    // Generate OG image (1200x630)
    // Create a background canvas and place the icon in the center
    const canvas = await sharp({
      create: {
        width: 1200,
        height: 630,
        channels: 3,
        background: { r: 255, g: 255, b: 255 }
      }
    })
      .png()
      .toBuffer();

    // Overlay the icon in the center
    await sharp(canvas)
      .composite([
        {
          input: await sharp(svgPath)
            .resize(400, 400)
            .png()
            .toBuffer(),
          left: 400,
          top: 115,
          blend: 'over'
        }
      ])
      .png()
      .toFile(ogImagePath);
    console.log('✓ Generated og-image.png (1200x630)');

    console.log('\nIcon generation complete!');
  } catch (error) {
    console.error('Error generating icons:', error);
    process.exit(1);
  }
}

generateIcons();
