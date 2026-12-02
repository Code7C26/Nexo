// Arma la carpeta del pitch, docs/pitch/ (npm run guia, en redes/): la guía de
// los que presentan, la factura de compra de ejemplo, los QR en PNG y la
// tarjeta para repartir. La
// presentación en sí la arma `npm run presentacion` en la raíz.
//
// La guía: saca una miniatura de cada diapositiva de docs/pitch/fuentes/
// index.html, las pone en los <img data-diapositiva> de pitch/guia.html y la
// imprime en PDF.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { chromium } from 'playwright';
import { servirRepo } from '../servidor.mjs';

const DPI = 600;
// Le anota al PNG su resolución (el bloque pHYs, justo después del IHDR), así
// se abre con la medida real de la tarjeta y no a 96 dpi.
function conDpi(png, dpi) {
  const porMetro = Math.round(dpi / 0.0254);
  const datos = Buffer.alloc(9);
  datos.writeUInt32BE(porMetro, 0);
  datos.writeUInt32BE(porMetro, 4);
  datos.writeUInt8(1, 8);
  const tipo = Buffer.from('pHYs');
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(9);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tipo, datos])));
  const finIhdr = 8 + 4 + 4 + 13 + 4;
  return Buffer.concat([png.subarray(0, finIhdr), largo, tipo, datos, crc, png.subarray(finIhdr)]);
}

const servidor = await servirRepo();
const carpeta = join(servidor.raiz, 'docs', 'pitch');
const destino = join(carpeta, 'Guía para presentar — Nexo.pdf');
// Los QR de docs/pitch/fuentes/qr, cada uno en una imagen de 1920 × 1080 para mostrar en
// pantalla completa, con abajo a dónde lleva. [archivo, título, dirección].
const QR = [
  ['probar-nexo', 'Probar Nexo', 'Entrar a un negocio de ejemplo, sin registrarse', 'nexosystem.duckdns.org/app#/probar'],
  ['repositorio-nexo', 'Repositorio en GitHub', 'El código, el README y el manual', 'github.com/Code7C26/Nexo'],
  ['landing-nexo', 'Conocer Nexo', 'Qué es, los planes y cómo empezar', 'nexosystem.duckdns.org'],
  ['instagram-nexo', 'Instagram @nexosystem.app', 'Las novedades de Nexo', 'instagram.com/nexosystem.app']
];

// El Chrome de la compu: así no hace falta bajar el Chromium de Playwright.
const navegador = await chromium.launch({ channel: 'chrome' });
try {
  // Las miniaturas: cada diapositiva como se ve al terminar de entrar, sin
  // la barra de progreso ni el contador (el número va en la guía).
  const diapos = await navegador.newPage({ viewport: { width: 1600, height: 900 } });
  await diapos.goto(`${servidor.base}/docs/pitch/fuentes/index.html`, { waitUntil: 'networkidle' });
  await diapos.evaluate(() => document.fonts.ready);
  await diapos.addStyleTag({
    content: '*, *::before, *::after { transition: none !important; animation: none !important; } html { scroll-behavior: auto !important; } .progreso, .pie { display: none !important; }'
  });
  const cantidad = await diapos.evaluate(() => {
    document.querySelectorAll('.slide').forEach((s) => s.classList.add('visible'));
    return document.querySelectorAll('.slide').length;
  });
  const miniaturas = [];
  for (let i = 0; i < cantidad; i++) {
    // Las que van en pasos salen en el último, salvo la del número que cuenta
    // (la 2), que queda en el primero.
    await diapos.evaluate(async (n) => {
      const slide = document.querySelectorAll('.slide')[n];
      slide.scrollIntoView({ behavior: 'instant' });
      await new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(listo)));
      if (slide.dataset.pasos && !slide.querySelector('[data-cifras]')) slide.dataset.paso = slide.dataset.pasos;
    }, i);
    const imagen = await diapos.screenshot({ type: 'jpeg', quality: 80 });
    miniaturas.push(`data:image/jpeg;base64,${imagen.toString('base64')}`);
  }

  const guia = await navegador.newPage();
  await guia.goto(`${servidor.base}/redes/pitch/guia.html`, { waitUntil: 'networkidle' });
  const huecos = await guia.locator('img[data-diapositiva]').count();
  if (huecos !== cantidad) {
    throw new Error(`La presentación tiene ${cantidad} diapositivas y la guía ${huecos}: renumerar guia.html.`);
  }
  await guia.evaluate(async (fuentes) => {
    const imgs = [...document.querySelectorAll('img[data-diapositiva]')];
    for (const img of imgs) img.src = fuentes[Number(img.dataset.diapositiva) - 1];
    await Promise.all(imgs.map((img) => img.decode()));
    await document.fonts.ready;
  }, miniaturas);
  await guia.pdf({
    path: destino,
    preferCSSPageSize: true,
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate:
      '<div style="width:100%;padding:0 14mm;font:8px Inter,sans-serif;color:#999;display:flex;justify-content:space-between"><span>Nexo · Guía para presentar el pitch</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>'
  });
  console.log(`${cantidad} diapositivas → ${destino}`);

  // La factura de compra de ejemplo, para la demo de "Cargar desde la factura".
  const factura = await navegador.newPage({ viewport: { width: 820, height: 1100 }, deviceScaleFactor: 2 });
  await factura.goto(`${servidor.base}/docs/pitch/fuentes/factura-textil-norte.html`, { waitUntil: 'networkidle' });
  await factura.pdf({ path: join(carpeta, 'Factura de compra de ejemplo.pdf'), preferCSSPageSize: true, printBackground: true });
  await factura.locator('.hoja').screenshot({ path: join(carpeta, 'Factura de compra de ejemplo.jpg'), type: 'jpeg', quality: 88 });

  // Desde una página del servidor, así las fuentes de frontend/fonts cargan.
  const qr = await navegador.newPage({ viewport: { width: 1920, height: 1080 } });
  await qr.goto(`${servidor.base}/redes/pitch/guia.html`);
  for (const [archivo, nombre, bajada, direccion] of QR) {
    const svg = readFileSync(join(servidor.raiz, 'docs', 'pitch', 'fuentes', 'qr', `${archivo}.svg`), 'utf8');
    await qr.setContent(`<style>
      @font-face { font-family: Inter; src: url("/frontend/fonts/inter.woff2"); font-weight: 100 900; }
      @font-face { font-family: Satoshi; src: url("/frontend/fonts/satoshi-700.woff2"); font-weight: 700; }
      body { margin: 0; width: 1920px; height: 1080px; background: #000; color: #f5f5f5; font-family: Inter, sans-serif;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 44px; }
      .caja { background: #fff; border-radius: 36px; padding: 28px; }
      .caja svg { display: block; width: 600px; height: 600px; }
      h1 { margin: 0; font: 700 76px/1 Satoshi, Inter, sans-serif; letter-spacing: -0.02em; }
      p { margin: 0; text-align: center; }
      .bajada { font-size: 36px; color: #b4b4b4; margin-top: -22px; }
      .direccion { font-size: 40px; font-weight: 600; color: #60a5fa; }
    </style>
    <div class="caja">${svg}</div><h1>${nombre}</h1><p class="bajada">${bajada}</p><p class="direccion">${direccion}</p>`);
    await qr.evaluate(() => document.fonts.ready);
    await qr.screenshot({ path: join(carpeta, 'QR', `${nombre}.png`) });
  }
  console.log(`Factura de ejemplo y ${QR.length} QR → ${carpeta}`);

  // La tarjeta para repartir: las dos caras de 9 × 5 cm para la imprenta, y
  // la A4 con 10 por cara y marcas de corte para imprimir en casa.
  // Una pestaña para cada una: ir a #hoja en la misma no recarga la página.
  for (const [hash, archivo] of [['', 'Tarjeta — Nexo.pdf'], ['#hoja', 'Tarjetas para imprimir — Nexo.pdf']]) {
    const tarjeta = await navegador.newPage();
    await tarjeta.goto(`${servidor.base}/docs/pitch/fuentes/tarjeta.html${hash}`, { waitUntil: 'networkidle' });
    await tarjeta.evaluate(() => document.fonts.ready);
    await tarjeta.pdf({ path: join(carpeta, archivo), preferCSSPageSize: true, printBackground: true });
  }
  // Y cada cara en PNG, con el sangrado, a 600 dpi: la imprenta que pide
  // imágenes. 600 dpi son 600 / 96 píxeles por píxel de CSS.
  const png = await navegador.newPage({ deviceScaleFactor: DPI / 96 });
  await png.goto(`${servidor.base}/docs/pitch/fuentes/tarjeta.html#png`, { waitUntil: 'networkidle' });
  await png.evaluate(() => document.fonts.ready);
  // El recorte, en píxeles de CSS: 96 × 56 mm, la tarjeta con el sangrado.
  // Chrome lo corta en píxeles enteros: hacia arriba, lo que sobra es negro
  // (las caras van separadas 4 mm, así el frente no asoma arriba del dorso).
  const MM = 96 / 25.4;
  const [ancho, alto] = [96 * MM, 56 * MM];
  for (const [i, cara] of ['frente', 'dorso'].entries()) {
    const imagen = await png.screenshot({ clip: { x: 0, y: i * (alto + 4 * MM), width: Math.ceil(ancho), height: Math.ceil(alto) } });
    writeFileSync(join(carpeta, `Tarjeta ${cara} — Nexo.png`), conDpi(imagen, DPI));
  }
  console.log(`Tarjeta → ${carpeta}`);
} finally {
  await navegador.close();
  servidor.cerrar();
}
