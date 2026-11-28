// "¿Cómo te cobran?" (hist. §236): un negocio nuevo nace solo con la caja y el
// efectivo, y el primer paso de la guía arma de una vez las cuentas adonde
// entra la plata y las formas de cobrar. Cubre el negocio recién nacido, el
// armado (con lo que pide cada medio), que volver a contestarlo no duplique,
// que un error no deje nada a medias, los permisos, el aislamiento y que los
// negocios de antes ya lo tengan hecho. Va aparte porque cada archivo levanta
// su servidor.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { levantarServidor, registrarEmpresa, crearEmpleado } from './servidor-de-prueba.js';

let servidor;
let admin;
let otro;
let empleado;

before(async () => {
  servidor = await levantarServidor();
  admin = await registrarEmpresa(servidor, { empresa: 'Almacén Nuevo', usuario: 'almacennuevo', cobros: false });
  otro = await registrarEmpresa(servidor, { empresa: 'Otro Almacén', usuario: 'otroalmacen', cobros: false });
  empleado = await crearEmpleado(servidor, admin, { usuario: 'cajeronuevo' });
});

after(async () => {
  await servidor?.cerrar();
});

const cuentas = async (cliente = admin) => (await cliente.get('/api/cuentas-tesoreria')).json;
const medios = async (cliente = admin) => (await cliente.get('/api/medios-cobro')).json;
const pasoHecho = async (cliente = admin) => (await cliente.get('/api/negocio/primeros-pasos')).json.cobros;

test('un negocio nuevo nace solo con la caja y el efectivo, y el paso de la guía sin hacer', async () => {
  assert.deepEqual((await cuentas()).map((c) => [c.nombre, c.tipo]), [['Efectivo', 'efectivo']]);
  assert.deepEqual((await medios()).map((m) => [m.nombre, m.tipo]), [['Efectivo', 'efectivo']]);
  assert.equal(await pasoHecho(), false);
});

test('el empleado no lo contesta, y lo que no vale no deja nada a medias', async () => {
  assert.equal((await empleado.post('/api/medios-cobro/armar', {})).status, 403);
  const malos = [
    [{ medios: [{ nombre: 'Efectivo', tipo: 'efectivo' }] }, /efectivo ya está/],
    [{ cuentas: [{ clave: 'a', nombre: 'Efectivo', tipo: 'banco' }] }, /es una caja/],
    [{ cuentas: [{ clave: 'a', nombre: 'Banco', tipo: 'efectivo' }] }, /tipo de cuenta/],
    [{ cuentas: [{ clave: 'a', nombre: 'A', tipo: 'banco' }, { clave: 'a', nombre: 'B', tipo: 'banco' }] }, /misma clave/],
    // La cuenta se crearía, pero el medio apunta a una que no existe: no queda nada.
    [{ cuentas: [{ clave: 'b', nombre: 'Banco Nación', tipo: 'banco' }], medios: [{ nombre: 'Débito', tipo: 'debito', cuenta: 'no-esta' }] }, /cuenta/],
    [{ cuentas: [{ clave: 'b', nombre: 'Banco Nación', tipo: 'banco' }], medios: [{ nombre: 'Débito', tipo: 'debito', cuenta: 'b', comision_pct: 120 }] }, /comisión/]
  ];
  for (const [cuerpo, error] of malos) {
    const r = await admin.post('/api/medios-cobro/armar', cuerpo);
    assert.equal(r.status, 400, JSON.stringify(cuerpo));
    assert.match(r.json.error, error);
  }
  assert.equal((await cuentas()).length, 1);
  assert.equal((await medios()).length, 1);
  assert.equal(await pasoHecho(), false);
});

test('arma las cuentas y los medios juntos, y volver a contestarlo no duplica', async () => {
  const pedido = {
    cuentas: [
      { clave: 'banco', nombre: 'Banco Galicia', tipo: 'banco' },
      { clave: 'mp', nombre: 'Mercado Pago', tipo: 'mercadopago' }
    ],
    medios: [
      { nombre: 'Transferencia', tipo: 'transferencia', cuenta: 'mp' },
      { nombre: 'Débito', tipo: 'debito', cuenta: 'banco', comision_pct: 0.8 },
      { nombre: 'Crédito', tipo: 'credito', cuenta: 'banco', comision_pct: 1.8, planes: [{ cuotas: 1 }, { cuotas: 3 }] }
    ]
  };
  const r = await admin.post('/api/medios-cobro/armar', pedido);
  assert.equal(r.status, 201, r.texto);
  assert.deepEqual(r.json, { cuentas: ['Banco Galicia', 'Mercado Pago'], medios: ['Transferencia', 'Débito', 'Crédito'] });

  const lasCuentas = await cuentas();
  const id = (nombre) => lasCuentas.find((c) => c.nombre === nombre).id;
  assert.deepEqual(lasCuentas.map((c) => c.tipo).sort(), ['banco', 'efectivo', 'mercadopago']);
  const losMedios = await medios();
  const medio = (nombre) => losMedios.find((m) => m.nombre === nombre);
  assert.deepEqual(losMedios.map((m) => m.nombre), ['Efectivo', 'Transferencia', 'Débito', 'Crédito']);
  assert.equal(medio('Transferencia').cuenta_tesoreria_id, id('Mercado Pago'));
  assert.equal(medio('Débito').cuenta_tesoreria_id, id('Banco Galicia'));
  assert.equal(medio('Débito').comision_pct, 0.8);
  assert.deepEqual(medio('Crédito').planes.map((p) => p.cuotas), [1, 3]);
  assert.equal(await pasoHecho(), true);

  // Otra vez lo mismo: la cuenta con ese nombre es esa, y el medio ya está.
  const otraVez = await admin.post('/api/medios-cobro/armar', pedido);
  assert.equal(otraVez.status, 201, otraVez.texto);
  assert.deepEqual(otraVez.json, { cuentas: [], medios: [] });
  assert.equal((await cuentas()).length, 3);
  assert.equal((await medios()).length, 4);

  const auditoria = (await admin.get('/api/auditoria')).json;
  const filas = Array.isArray(auditoria) ? auditoria : auditoria.filas;
  assert.ok(filas.some((f) => /¿Cómo te cobran\?" contestado: Transferencia, Débito, Crédito/.test(f.detalle)));
  assert.ok(filas.some((f) => /Cuenta "Banco Galicia" \(banco\) creada/.test(f.detalle)));
});

test('contestarlo con solo efectivo también deja el paso hecho', async () => {
  const r = await otro.post('/api/medios-cobro/armar', {});
  assert.equal(r.status, 201, r.texto);
  assert.equal(await pasoHecho(otro), true);
  assert.equal((await medios(otro)).length, 1);
});

test('no se puede mandar la plata a la cuenta de otro negocio', async () => {
  const ajena = (await cuentas()).find((c) => c.tipo === 'banco');
  const r = await otro.post('/api/medios-cobro/armar', { medios: [{ nombre: 'Débito', tipo: 'debito', cuenta: ajena.id }] });
  assert.equal(r.status, 400);
  assert.equal((await medios(otro)).length, 1);
});

test('los negocios de antes ya lo tienen hecho, y el que acaba de nacer no', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nexo-cobran-'));
  const dbPath = path.join(dir, 'nexo.db');
  try {
    const primero = await levantarServidor({ dbPath });
    await registrarEmpresa(primero, { empresa: 'De Antes', usuario: 'deantes' });
    await registrarEmpresa(primero, { empresa: 'Recién Nacido', usuario: 'reciennacido', cobros: false });
    await primero.cerrar();
    // La base como estaba antes de la pregunta: sin la marca, y la versión de
    // antes de esta migración.
    const base = new DatabaseSync(dbPath);
    base.exec('UPDATE organizaciones SET cobros_armados = NULL');
    base.exec('PRAGMA user_version = 4');
    base.close();

    const segundo = await levantarServidor({ dbPath });
    await segundo.cerrar();
    const despues = new DatabaseSync(dbPath);
    const marca = (nombre) => despues.prepare('SELECT cobros_armados FROM organizaciones WHERE nombre = ?').get(nombre).cobros_armados;
    assert.ok(marca('De Antes'));
    assert.equal(marca('Recién Nacido'), null);
    assert.ok(despues.prepare('PRAGMA user_version').get().user_version >= 5);
    despues.close();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
