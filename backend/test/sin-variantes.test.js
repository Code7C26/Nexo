// Sacar las variantes de un producto (la remera que se vende sin talle): el
// stock de todas pasa al producto con su costo promedio, el mostrador lo
// muestra suelto y se vende sin elegir talle.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { levantarServidor, registrarEmpresa } from './servidor-de-prueba.js';

let servidor;
let admin;

before(async () => {
  servidor = await levantarServidor();
  admin = await registrarEmpresa(servidor, { empresa: 'Ropa Sin Talles', usuario: 'sintalles' });
});

after(async () => {
  await servidor?.cerrar();
});

test('el stock de cada talle pasa al producto con su costo promedio, y se vende sin talle', async () => {
  const remera = (await admin.post('/api/productos', { nombre: 'Remera básica', precio_venta: 15000 })).json.id;
  const talle = (await admin.post(`/api/productos/${remera}/atributos`, { nombre: 'Talle' })).json.id;
  const variantes = [];
  for (const v of ['S', 'M']) {
    const valor = (await admin.post(`/api/productos/${remera}/atributos/${talle}/valores`, { valor: v })).json.id;
    variantes.push((await admin.post(`/api/productos/${remera}/variantes`, { valores: [{ atributo_id: talle, valor_id: valor }] })).json.id);
  }
  const stock = await admin.post('/api/carga-inicial/stock', {
    filas: [
      { producto_id: remera, variante_id: variantes[0], cantidad: 10, costo: 5000 },
      { producto_id: remera, variante_id: variantes[1], cantidad: 30, costo: 7000 }
    ]
  });
  assert.equal(stock.status, 200, stock.texto);

  const r = await admin.post(`/api/productos/${remera}/sin-variantes`);
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual(r.json, { variantes: 2, stock: 40, costo: 6500 });

  const producto = (await admin.get('/api/productos')).json.find((p) => p.id === remera);
  assert.equal(producto.tiene_variantes, false);
  assert.equal(producto.stock, 40);
  const enMostrador = (await admin.get('/api/pos/catalogo')).json.filter((i) => i.producto_id === remera);
  assert.deepEqual(enMostrador.map((i) => i.variante_id), [null]);

  const venta = await admin.post('/api/ventas', {
    cliente: 'Consumidor final',
    items: [{ producto_id: remera, cantidad: 2, precio_unitario: 15000 }]
  });
  assert.equal(venta.status, 201, venta.texto);
  assert.equal((await admin.get('/api/productos')).json.find((p) => p.id === remera).stock, 38);

  assert.equal((await admin.post(`/api/productos/${remera}/sin-variantes`)).status, 400);
});
