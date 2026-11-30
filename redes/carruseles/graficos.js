// Dibuja los gráficos de las piezas a partir de sus números, para no escribir
// los trazos a mano:
//   <svg class="linea" data-serie="3 5 4 8"> → la línea de una tarjeta, con su sombra;
//   <svg class="area" data-serie="…" data-serie2="…"> → ventas (barras) y ganancia (línea);
//   <div class="dona" data-partes="41 33 18 8" data-colores="#… #…"> → la dona.
const NS = 'http://www.w3.org/2000/svg';
const numeros = (texto) => texto.trim().split(/\s+/).map(Number);

const puntos = (valores, ancho, alto, margen) => {
  const max = Math.max(...valores);
  const min = Math.min(...valores);
  return valores.map((v, i) => [
    (i / (valores.length - 1)) * ancho,
    margen + (1 - (v - min) / (max - min || 1)) * (alto - margen * 2),
  ]);
};
const trazo = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

const agregar = (padre, etiqueta, atributos) => {
  const el = document.createElementNS(NS, etiqueta);
  for (const [k, v] of Object.entries(atributos)) el.setAttribute(k, v);
  padre.append(el);
  return el;
};

let ids = 0;
for (const svg of document.querySelectorAll('svg.linea[data-serie]')) {
  const [ancho, alto] = [400, 80];
  svg.setAttribute('viewBox', `0 0 ${ancho} ${alto}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const color = svg.dataset.color ?? '#60a5fa';
  const pts = puntos(numeros(svg.dataset.serie), ancho, alto, 8);
  const id = `sombra${ids++}`;
  const grad = agregar(agregar(svg, 'defs', {}), 'linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  agregar(grad, 'stop', { offset: '0', 'stop-color': color, 'stop-opacity': '0.3' });
  agregar(grad, 'stop', { offset: '1', 'stop-color': color, 'stop-opacity': '0' });
  agregar(svg, 'path', { d: `${trazo(pts)} L${ancho},${alto} L0,${alto} Z`, fill: `url(#${id})` });
  agregar(svg, 'path', { d: trazo(pts), fill: 'none', stroke: color, 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke' });
}

for (const svg of document.querySelectorAll('svg.area[data-serie]')) {
  const [ancho, alto] = [600, 220];
  svg.setAttribute('viewBox', `0 0 ${ancho} ${alto}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const ventas = numeros(svg.dataset.serie);
  const ganancia = numeros(svg.dataset.serie2);
  const tope = Math.max(...ventas) * 1.08;
  for (const y of [0.25, 0.5, 0.75]) {
    agregar(svg, 'line', { x1: 0, x2: ancho, y1: alto * y, y2: alto * y, stroke: 'rgba(255,255,255,0.08)', 'stroke-width': 1 });
  }
  // Las ventas en barras y la ganancia en una línea encima, como en el Resumen.
  const paso = ancho / ventas.length;
  ventas.forEach((v, i) => {
    const h = (v / tope) * alto;
    agregar(svg, 'rect', { x: i * paso + paso * 0.18, y: alto - h, width: paso * 0.64, height: h, rx: 3, fill: '#2563eb' });
  });
  const pts = ganancia.map((v, i) => [i * paso + paso / 2, alto - (v / tope) * alto]);
  agregar(svg, 'path', { d: trazo(pts), fill: 'none', stroke: '#f5f5f5', 'stroke-width': 3, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' });
}

for (const dona of document.querySelectorAll('.dona[data-partes]')) {
  const partes = numeros(dona.dataset.partes);
  const colores = dona.dataset.colores.split(' ');
  const total = partes.reduce((a, b) => a + b, 0);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  const r = 40;
  const largo = 2 * Math.PI * r;
  let desde = 0;
  partes.forEach((p, i) => {
    const tramo = (p / total) * largo;
    agregar(svg, 'circle', {
      cx: 50, cy: 50, r, fill: 'none', stroke: colores[i], 'stroke-width': 13,
      'stroke-dasharray': `${Math.max(tramo - 1.2, 0.5)} ${largo}`, 'stroke-dashoffset': -desde,
    });
    desde += tramo;
  });
  dona.prepend(svg);
}
