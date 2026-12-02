// Planes de Nexo (hist. §98): los topes de Gratis, la prueba de 14 días, el
// script que cambia el plan y que un negocio no pueda cambiárselo solo. Con su
// propio servidor: llena un negocio hasta el tope y no tiene que cruzarse con
// lo que prueba api.test.js.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { ACEPTA, crearCliente, crearEmpleado, levantarServidor, registrarEmpresa } from './servidor-de-prueba.js';
import { fechaDeHoy } from '../fecha.js';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let servidor;

before(async () => {
  servidor = await levantarServidor();
});

after(async () => {
  await servidor?.cerrar();
});

// scripts/plan.mjs contra la base del servidor de prueba.
function scriptPlan(...args) {
  const r = spawnSync(process.execPath, ['scripts/plan.mjs', ...args], {
    cwd: raiz,
    env: { ...process.env, NEXO_DB_PATH: path.join(servidor.dir, 'nexo.db') },
    encoding: 'utf8'
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const esTope = (r) => r.status === 403 && r.json?.codigo === 'limite_plan';

test('los planes se leen sin sesión', async () => {
  const r = await crearCliente(servidor.url).get('/api/auth/planes');
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.json.planes.map((p) => [p.clave, p.precio]),
    [['gratis', 0], ['emprendedor', 29900], ['pro', 49900]]
  );
  assert.equal(r.json.dias_prueba, 14);
  const gratis = r.json.planes[0];
  assert.deepEqual([gratis.usuarios, gratis.productos, gratis.ventas_mes, gratis.marca], [1, 50, 100, true]);
});

test('Gratis: un usuario, un negocio, 50 productos y 100 ventas por mes, sin frenar las cuotas', async () => {
  const admin = await registrarEmpresa(servidor, { empresa: 'Medialunas Tomi', usuario: 'tomi', plan: 'gratis' });
  const negocio = (await admin.get('/api/negocio')).json;
  assert.equal(negocio.plan.clave, 'gratis');
  assert.equal(negocio.plan.vence, null);
  assert.equal(negocio.plan.marca, true);
  assert.deepEqual(negocio.plan.uso.usuarios, { usados: 1, tope: 1 });

  // Usuarios y negocios.
  // Invitar a alguien ya cuenta (hist. §104): si no, se invitaría a más gente
  // de la que entra.
  const empleado = await admin.post('/api/invitaciones', { email: 'ayudante@nexo.test' });
  assert.ok(esTope(empleado), empleado.texto);
  assert.match(empleado.json.error, /Emprendedor/);
  const otroNegocio = await admin.post('/api/negocios', { nombre: 'Otro local', rubro: 'comercio' });
  assert.ok(esTope(otroNegocio), otroNegocio.texto);
  assert.match(otroNegocio.json.error, /Pro/);

  // Un plan de socios ocupa un lugar (su servicio), y sus cuotas nunca se
  // frenan: se arma antes de llenar el catálogo.
  const planSocio = await admin.post('/api/planes-socio', { nombre: 'Pase', opciones: [{ meses: 1, precio: 1000 }] });
  assert.equal(planSocio.status, 201, planSocio.texto);
  const servicio = await admin.post('/api/productos', { nombre: 'Medialuna', precio_venta: 100, tipo: 'servicio' });
  assert.equal(servicio.status, 201, servicio.texto);
  for (let i = 3; i <= 50; i++) {
    const r = await admin.post('/api/productos', { nombre: `Producto ${i}`, precio_venta: 10 });
    assert.equal(r.status, 201, `producto ${i}: ${r.texto}`);
  }
  const elCincuenta1 = await admin.post('/api/productos', { nombre: 'Uno de más', precio_venta: 10 });
  assert.ok(esTope(elCincuenta1), elCincuenta1.texto);
  // Uno inactivo no cuenta; reactivarlo sí.
  const inactivo = await admin.post('/api/productos', { nombre: 'Guardado', precio_venta: 10, activo: false });
  assert.equal(inactivo.status, 201, inactivo.texto);
  assert.ok(esTope(await admin.patch(`/api/productos/${inactivo.json.id}`, { activo: true })));
  // Una compra que crea un producto por nombre se deshace entera.
  const comprasAntes = (await admin.get('/api/compras')).json.length;
  const compra = await admin.post('/api/compras', { proveedor: 'Molino', items: [{ producto: 'Harina', cantidad: 1, precio_unitario: 10 }] });
  assert.equal(compra.status, 403, compra.texto);
  assert.equal((await admin.get('/api/compras')).json.length, comprasAntes);
  assert.ok(!(await admin.get('/api/productos')).json.some((p) => p.nombre === 'Harina'));

  // Ventas del mes.
  const venta = { cliente: 'Juan', items: [{ producto_id: servicio.json.id, cantidad: 1, precio_unitario: 100 }] };
  let primera;
  for (let i = 1; i <= 100; i++) {
    const r = await admin.post('/api/ventas', venta);
    assert.equal(r.status, 201, `venta ${i}: ${r.texto}`);
    primera ??= r.json.id;
  }
  assert.ok(esTope(await admin.post('/api/ventas', venta)));
  // Una anulada deja lugar, y restaurarla lo vuelve a ocupar.
  const anulada = await admin.post(`/api/ventas/${primera}/anular`);
  assert.ok(anulada.status < 300, anulada.texto);
  const otra = await admin.post('/api/ventas', venta);
  assert.equal(otra.status, 201, otra.texto);
  assert.ok(esTope(await admin.post(`/api/ventas/${primera}/restaurar`)));

  // La cuota de un socio se genera igual y no cuenta.
  const socio = await admin.post('/api/socios', { cliente: { nombre: 'Lucía' }, planes: [{ opcion_id: planSocio.json.opciones[0].id }] });
  assert.equal(socio.status, 201, socio.texto);
  assert.equal(socio.json.cuotas.length, 1);
  assert.deepEqual((await admin.get('/api/negocio')).json.plan.uso.ventas_mes, { usados: 100, tope: 100 });

  // El plan no se cambia por la API: PUT /api/negocio lo ignora.
  assert.equal((await admin.put('/api/negocio', { plan: 'pro', plan_vence: null })).status, 200);
  assert.equal((await admin.get('/api/negocio')).json.plan.clave, 'gratis');
});

test('la prueba de Pro dura 14 días, deja sumar negocios y al vencer cae a Gratis', async () => {
  const admin = await registrarEmpresa(servidor, { empresa: 'Pyme Pro', usuario: 'pyme', plan: 'pro' });
  const negocio = (await admin.get('/api/negocio')).json;
  assert.equal(negocio.plan.clave, 'pro');
  assert.equal(negocio.plan.dias_restantes, 14);
  assert.ok(negocio.plan.vence > fechaDeHoy());
  assert.deepEqual(negocio.plan.uso.usuarios, { usados: 1, tope: null });

  // El negocio que se suma nace con el mismo plan y vencimiento.
  const sucursal = await admin.post('/api/negocios', { nombre: 'Pyme Pro Sucursal', rubro: 'comercio' });
  assert.equal(sucursal.status, 201, sucursal.texto);
  const deLaSucursal = (await admin.get('/api/negocio')).json.plan;
  assert.deepEqual([deLaSucursal.clave, deLaSucursal.vence], ['pro', negocio.plan.vence]);

  // Vencida (con el script, como la activa el dueño de Nexo), rige Gratis.
  assert.match(scriptPlan('--negocio', String(negocio.id), '--plan', 'pro', '--hasta', '2020-01-31'), /venció/);
  assert.equal((await admin.post(`/api/negocios/${negocio.id}/entrar`)).status, 204);
  const vencido = (await admin.get('/api/negocio')).json.plan;
  assert.equal(vencido.clave, 'gratis');
  assert.deepEqual(vencido.vencido, { clave: 'pro', nombre: 'Pro', vencio: '2020-01-31' });
  assert.ok(esTope(await admin.post('/api/negocios', { nombre: 'Otra más', rubro: 'comercio' })));

  // Activada de nuevo sin vencimiento.
  scriptPlan('--negocio', String(negocio.id), '--plan', 'pro');
  assert.equal((await admin.get('/api/negocio')).json.plan.clave, 'pro');
  assert.match(scriptPlan('--ver', String(negocio.id)), /Pro, sin vencimiento/);
  const auditoria = (await admin.get('/api/auditoria')).json;
  const filas = Array.isArray(auditoria) ? auditoria : auditoria.filas ?? auditoria.items ?? [];
  assert.ok(filas.some((f) => /Plan cambiado a Pro/.test(f.detalle ?? '')), 'el cambio de plan queda en la auditoría');
});

test('el plan es de la cuenta: vale para todos sus negocios, y quien trabaja en uno ajeno no lo hereda (hist. §168)', async () => {
  const admin = await registrarEmpresa(servidor, { empresa: 'Cuenta Pro', usuario: 'cuentapro', plan: 'pro' });
  const principal = (await admin.get('/api/negocio')).json;
  const segundo = await admin.post('/api/negocios', { nombre: 'Cuenta Pro Sucursal', rubro: 'comercio' });
  assert.equal(segundo.status, 201, segundo.texto);

  // Mis negocios: los dos son suyos, con el mismo plan.
  const lista = (await admin.get('/api/negocios')).json;
  assert.equal(lista.length, 2);
  for (const n of lista) {
    assert.equal(n.rol, 'admin');
    assert.equal(n.es_propio, true);
    assert.equal(n.propietario, null);
    assert.equal(n.plan.clave, 'pro');
  }

  // Cambiar el plan de uno cambia el de la cuenta entera.
  scriptPlan('--negocio', String(principal.id), '--plan', 'emprendedor');
  assert.deepEqual((await admin.get('/api/negocios')).json.map((n) => n.plan.clave), ['emprendedor', 'emprendedor']);

  // Quien trabaja en el negocio ajeno ve el plan de su dueño, no es propietario
  // y no puede sumar negocios con él.
  const empleado = await crearEmpleado(servidor, admin, { usuario: 'vendedorpro' });
  const suyos = (await empleado.get('/api/negocios')).json;
  assert.equal(suyos.length, 1);
  assert.equal(suyos[0].rol, 'empleado');
  assert.equal(suyos[0].es_propio, false);
  assert.equal(typeof suyos[0].propietario, 'string');
  assert.equal(suyos[0].plan.clave, 'emprendedor');
  scriptPlan('--negocio', String(principal.id), '--plan', 'pro');
  assert.equal((await empleado.get('/api/negocios')).json[0].plan.clave, 'pro');
  assert.equal((await empleado.post('/api/negocios', { nombre: 'Del empleado', rubro: 'comercio' })).status, 403);
});

test('el contacto de la landing cae en el CRM del negocio de ventas, y en ningún otro (hist. §99)', async () => {
  // Sin NEXO_NEGOCIO_VENTAS, el contacto está apagado.
  const anonimo = crearCliente(servidor.url);
  const consulta = { nombre: 'Rosa', negocio: 'Panadería Rosa', contacto: '351 555-0101', mensaje: '¿Sirve para dos locales?', plan: 'pro' };
  assert.equal((await anonimo.post('/api/publico/consulta', consulta)).status, 503);

  const otro = await levantarServidor({ env: { NEXO_NEGOCIO_VENTAS: '1', NEXO_CONTACTO_WHATSAPP: '+54 9 351 555-0000' } });
  try {
    const ventas = await registrarEmpresa(otro, { empresa: 'Nexo', usuario: 'nexo-ventas' });
    const ajeno = await registrarEmpresa(otro, { empresa: 'Otro negocio', usuario: 'ajeno' });
    const publico = crearCliente(otro.url);
    assert.equal((await publico.get('/api/auth/planes')).json.contacto.whatsapp, '5493515550000');

    assert.equal((await publico.post('/api/publico/consulta', consulta)).status, 201);
    // El campo trampa responde bien y no crea nada; un dato inválido, 400.
    assert.equal((await publico.post('/api/publico/consulta', { ...consulta, nombre: 'Bot', sitio: 'http://spam' })).status, 201);
    for (const malo of [{ ...consulta, nombre: '' }, { ...consulta, contacto: 'mañana' }, { ...consulta, plan: 'constructor' }]) {
      assert.equal((await publico.post('/api/publico/consulta', malo)).status, 400, JSON.stringify(malo));
    }

    const oportunidades = (await ventas.get('/api/crm/oportunidades')).json;
    const lista = Array.isArray(oportunidades) ? oportunidades : oportunidades.oportunidades ?? [];
    assert.deepEqual(
      lista.map((o) => [o.contacto_nombre ?? o.nombre, o.origen, o.interes]),
      [['Rosa', 'web', 'Quiere el plan Pro para "Panadería Rosa"']]
    );
    const deAjeno = (await ajeno.get('/api/crm/oportunidades')).json;
    assert.equal((Array.isArray(deAjeno) ? deAjeno : deAjeno.oportunidades ?? []).length, 0);
  } finally {
    await otro.cerrar();
  }
});

test('un plan desconocido en el alta responde 400', async () => {
  const r = await crearCliente(servidor.url).post('/api/auth/registro', { ...ACEPTA,
    empresa: 'X',
    email_cuenta: 'plan-raro@nexo.test',
    nombre: 'X',
    password: 'clave-segura-1',
    plan: 'constructor'
  });
  assert.equal(r.status, 400);
});

test('el asistente con IA es del plan Pro: Gratis y Emprendedor lo tienen frenado', async () => {
  const admin = await registrarEmpresa(servidor, { empresa: 'Asistente por plan', usuario: 'asisplan', plan: 'gratis' });
  const { id } = (await admin.get('/api/negocio')).json;
  const frase = { texto: 'Vendí 2 remeras a 10 mil' };
  for (const plan of ['gratis', 'emprendedor']) {
    if (plan !== 'gratis') scriptPlan('--negocio', String(id), '--plan', plan);
    assert.deepEqual((await admin.get('/api/asistente/capacidades')).json, { ia: false, voz: false }, plan);
    const r = await admin.post('/api/asistente/interpretar', frase);
    assert.ok(esTope(r), `${plan}: ${r.texto}`);
    const audio = await admin.pedir('POST', '/api/asistente/transcribir', 'x', { 'content-type': 'audio/webm' });
    assert.ok(esTope(audio), `${plan} (voz): ${audio.texto}`);
  }
  scriptPlan('--negocio', String(id), '--plan', 'pro');
  assert.equal((await admin.get('/api/asistente/capacidades')).json.ia, true);
  assert.ok(!esTope(await admin.post('/api/asistente/interpretar', frase)));
});

test('Tienda Nube, Mercado Libre, Mercado Pago y ARCA son desde Emprendedor; ver y desconectar se puede siempre', async () => {
  const admin = await registrarEmpresa(servidor, { empresa: 'Kiosco Gratis', usuario: 'kioscogratis', plan: 'gratis' });
  const negocio = (await admin.get('/api/negocio')).json;
  assert.equal(negocio.plan.integraciones, false);
  assert.equal(negocio.mercado_pago.conectado, false);

  for (const canal of ['tiendanube', 'mercadolibre', 'mercadopago']) {
    const ver = await admin.get(`/api/integraciones/${canal}`);
    assert.equal(ver.status, 200, ver.texto);
    assert.equal(ver.json.plan_lo_incluye, false);
    const conectar = await admin.post(`/api/integraciones/${canal}/conectar`);
    assert.equal(conectar.status, 403, `${canal}: ${conectar.texto}`);
    assert.equal(conectar.json.codigo, 'limite_plan');
    assert.notEqual((await admin.post(`/api/integraciones/${canal}/desconectar`)).json?.codigo, 'limite_plan');
  }
  assert.equal((await admin.get('/api/factura-electronica')).json.plan_lo_incluye, false);
  const fe = await admin.put('/api/factura-electronica', { punto_venta: 4 });
  assert.equal(fe.status, 403);
  assert.equal(fe.json.codigo, 'limite_plan');

  // Emprendedor ya los trae.
  scriptPlan('--negocio', String(negocio.id), '--plan', 'emprendedor');
  assert.equal((await admin.get('/api/integraciones/tiendanube')).json.plan_lo_incluye, true);
  assert.notEqual((await admin.post('/api/integraciones/tiendanube/conectar')).json?.codigo, 'limite_plan');
  assert.equal((await admin.put('/api/factura-electronica', { punto_venta: 4 })).status, 200);
});
