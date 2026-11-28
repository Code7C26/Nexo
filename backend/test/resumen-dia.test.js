// El resumen del día por mail (hist. §238): cada admin elige la hora, sale
// solo una vez por día y solo los días con movimiento, con los números del
// Resumen. Cubre la hora (lo que vale y quién la pone), que antes de la hora
// no salga, que salga una sola vez, el día sin movimiento, el de prueba, el
// aislamiento entre negocios y las frases. Va aparte porque cada archivo
// levanta su servidor: este, con una zona horaria donde ya pasaron las 12 y
// la tarea corriendo seguido.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { levantarServidor, registrarEmpresa, crearEmpleado } from './servidor-de-prueba.js';
import { armarResumenDelDia, huboMovimiento } from '../resumen-dia.js';

// Una zona donde ahora son entre las 13 y las 21: la hora 12 ya pasó y la 23
// todavía no, sin que la prueba cruce de día.
function zonaDeLaTarde() {
  const ahora = new Date().getUTCHours();
  for (let corrimiento = -12; corrimiento <= 14; corrimiento++) {
    const hora = (ahora + corrimiento + 24) % 24;
    if (hora >= 13 && hora <= 21) return corrimiento >= 0 ? `Etc/GMT-${corrimiento}` : `Etc/GMT+${-corrimiento}`;
  }
  throw new Error('No hay zona de la tarde');
}

let servidor;
let kiosco;
let otro;
let empleado;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
// Los resúmenes, sin el mail del alta (el código) ni la invitación.
const resumenes = (para) => servidor.leerMails(para).filter((m) => /hoy vendiste|tu resumen de hoy/.test(m.asunto));
async function esperarResumen(para) {
  for (let i = 0; i < 50 && !resumenes(para).length; i++) await esperar(100);
}

before(async () => {
  servidor = await levantarServidor({ env: { NEXO_ZONA_HORARIA: zonaDeLaTarde(), NEXO_RESUMEN_CADA_MS: '200' } });
  kiosco = await registrarEmpresa(servidor, { empresa: 'Kiosco Resumen', usuario: 'kioscoresumen', extra: { rubro: 'kiosco' } });
  otro = await registrarEmpresa(servidor, { empresa: 'Otro Resumen', usuario: 'otroresumen', extra: { rubro: 'kiosco' } });
  empleado = await crearEmpleado(servidor, kiosco, { usuario: 'cajeroresumen' });

  const alfajor = (await kiosco.post('/api/productos', { nombre: 'Alfajor triple', precio_venta: 1000 })).json.id;
  const stock = await kiosco.post('/api/carga-inicial/stock', { filas: [{ producto_id: alfajor, cantidad: 100, costo: 400 }] });
  assert.equal(stock.status, 200, stock.texto);
  const venta = await kiosco.post('/api/ventas', { cliente: 'Ana', items: [{ producto_id: alfajor, cantidad: 3, precio_unitario: 1000 }] });
  assert.equal(venta.status, 201, venta.texto);
  const caja = (await kiosco.get('/api/cuentas-tesoreria')).json.find((c) => c.tipo === 'efectivo');
  const cobro = await kiosco.post(`/api/ventas/${venta.json.id}/cobros`, { importe: 2000, cuenta_tesoreria_id: caja.id });
  assert.equal(cobro.status, 201, cobro.texto);
});

after(async () => {
  await servidor?.cerrar();
});

test('la hora la pone cada admin, entre las 12 y las 23; el empleado no lo ve', async () => {
  const antes = (await kiosco.get('/api/resumen-dia')).json;
  assert.deepEqual(antes, { hora: null, email: 'kioscoresumen@nexo.test', email_verificado: true, mail_listo: true });
  for (const hora of [11, 24, 'x', 20.5]) {
    const r = await kiosco.put('/api/resumen-dia', { hora });
    assert.equal(r.status, 400, String(hora));
  }
  assert.equal((await empleado.get('/api/resumen-dia')).status, 403);
  assert.equal((await empleado.put('/api/resumen-dia', { hora: 12 })).status, 403);
  assert.equal((await empleado.post('/api/resumen-dia/probar', {})).status, 403);
});

test('antes de la hora no sale; a la hora sale una vez, con los números del día', async () => {
  assert.equal((await kiosco.put('/api/resumen-dia', { hora: 23 })).json.hora, 23);
  await esperar(800);
  assert.equal(resumenes('kioscoresumen@nexo.test').length, 0);

  assert.equal((await kiosco.put('/api/resumen-dia', { hora: 12 })).json.hora, 12);
  await esperarResumen('kioscoresumen@nexo.test');
  await esperar(800);
  const salieron = resumenes('kioscoresumen@nexo.test');
  assert.equal(salieron.length, 1, 'una sola vez por día');
  const [mail] = salieron;
  assert.equal(mail.asunto, 'Kiosco Resumen: hoy vendiste $ 3.000');
  assert.match(mail.texto, /Vendiste \$ 3\.000 en 1 venta\./);
  assert.match(mail.texto, /pasado no hubo ventas\./);
  assert.match(mail.texto, /Ganancia bruta: \$ 1\.800 · 60 %/);
  assert.match(mail.texto, /DÓNDE ENTRÓ LA PLATA\nEfectivo: \$ 2\.000 · 100 %/);
  assert.match(mail.texto, /Alfajor triple: 3 unidades · \$ 3\.000/);
  assert.match(mail.texto, /Te deben: \$ 1\.000/);
  assert.match(mail.texto, /\/app#\/dashboard/);

  // Cambiarle la hora después no lo manda de nuevo.
  await kiosco.put('/api/resumen-dia', { hora: 13 });
  await esperar(600);
  assert.equal(resumenes('kioscoresumen@nexo.test').length, 1);
});

test('un día sin movimiento no sale; el de prueba sí, y no más de uno por minuto', async () => {
  await otro.put('/api/resumen-dia', { hora: 12 });
  await esperar(800);
  assert.equal(resumenes('otroresumen@nexo.test').length, 0);

  const r = await otro.post('/api/resumen-dia/probar', {});
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.email, 'otroresumen@nexo.test');
  const [mail] = resumenes('otroresumen@nexo.test');
  assert.equal(mail.asunto, 'Otro Resumen: tu resumen de hoy');
  assert.match(mail.texto, /Hoy no hubo ventas\./);
  // Cada negocio, lo suyo.
  assert.doesNotMatch(mail.texto, /Alfajor|Ana/);
  assert.equal((await otro.post('/api/resumen-dia/probar', {})).status, 429);
});

test('las frases: la comparación, lo que se pierde y lo que no hace falta decir', () => {
  const base = {
    negocio: 'Lola',
    hoy: '2026-11-27',
    url: 'https://nexo/app#/dashboard',
    ventas: { cantidad_ventas: 2, ventas_netas: 15000, ticket_promedio: 7500 },
    antes: { cantidad_ventas: 1, ventas_netas: 10000 },
    resultado: { ventas: 15000, costo_mercaderia: 9000, ganancia_bruta: 6000, gastos_operativos: 8000, resultado: -2000 },
    cobros: [],
    masVendidos: [],
    socios: null,
    pendiente: { por_cobrar: { total: 0, vencido: 0 }, sin_stock: 0, stock_bajo: 0 },
    revisar: 0
  };
  const r = armarResumenDelDia(base);
  assert.equal(r.titulo, 'Tu viernes 27 de noviembre en Lola');
  assert.equal(r.parrafos[1], 'Es 50 % más que el viernes pasado ($ 10.000).');
  const fila = (nombre) => r.bloques[0].filas.find((f) => f.nombre === nombre)?.valor;
  assert.equal(fila('Gastos'), '$ 8.000 · 53 %');
  assert.equal(fila('Perdiste'), '$ 2.000');
  // Sin cobros, productos ni nada que mirar, esos bloques no van.
  assert.deepEqual(r.bloques.map((b) => b.titulo), ['Cómo te fue']);

  const menos = armarResumenDelDia({ ...base, ventas: { ...base.ventas, ventas_netas: 7500 } });
  assert.equal(menos.parrafos[1], 'Es 25 % menos que el viernes pasado ($ 10.000).');
  const conSocios = armarResumenDelDia({ ...base, socios: { entradas: 14 }, revisar: 2 });
  assert.deepEqual(conSocios.bloques.at(-2), { titulo: 'Socios', filas: [{ nombre: 'Entradas de hoy', valor: '14' }] });
  assert.deepEqual(conSocios.bloques.at(-1).filas, [{ nombre: 'Para revisar en el Resumen', valor: '2 cosas' }]);

  const quieto = { ventas: { cantidad_ventas: 0 }, cobros: [{ importe: 0 }], resultado: { gastos_operativos: 0 } };
  assert.equal(huboMovimiento(quieto), false);
  assert.equal(huboMovimiento({ ...quieto, cobros: [{ importe: 500 }] }), true);
});
