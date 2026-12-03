// La cuota solo el mes en que vino (hist. §240): el negocio elige en Planes
// que la cuota no nazca sola cada mes, sino cuando el socio viene (como el
// gimnasio que anota en su planilla a los que van viniendo y le cobra el mes
// solo a esos). En Cuotas se marca "Vino" y nace la del mes; "No vino" la
// saca si nadie la cobró; una clase o un ingreso también cuentan. Volver a
// "todos los meses" no cobra los meses que no vino.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { crearEmpleado, levantarServidor, registrarEmpresa } from './servidor-de-prueba.js';

const ZONA = 'America/Argentina/Buenos_Aires';
const dia = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: ZONA });
const hoy = dia(0);
const mes = hoy.slice(0, 7);
const diaSemana = (fecha) => (new Date(`${fecha}T12:00:00Z`).getUTCDay() + 6) % 7;

let servidor;
let admin;
let recepcion;
let otro;
const planes = {};
const mensual = (plan) => ({ opcion_id: plan.opciones[0].id });

before(async () => {
  servidor = await levantarServidor();
  admin = await registrarEmpresa(servidor, { empresa: 'Dojo Si Viene', usuario: 'dojosiviene' });
  recepcion = await crearEmpleado(servidor, admin, { usuario: 'recepcionsiviene', nombre: 'Recepción' });
  otro = await registrarEmpresa(servidor, { empresa: 'Otro Dojo Si Viene', usuario: 'otrosiviene' });
  for (const [nombre, precio] of [['BJJ', 60000], ['MMA', 50000]]) {
    const r = await admin.post('/api/planes-socio', { nombre, opciones: [{ meses: 1, precio }] });
    assert.equal(r.status, 201, r.texto);
    planes[nombre] = r.json;
  }
  const combo = await admin.post('/api/descuentos-socio', {
    nombre: 'Promo BJJ + MMA',
    aplica: 'combo',
    planes: [planes.BJJ.id, planes.MMA.id],
    precio_combo: 80000
  });
  assert.equal(combo.status, 201, combo.texto);
});

after(async () => {
  await servidor?.cerrar();
});

const alta = async (nombre, conPlanes) => {
  const r = await admin.post('/api/socios', { cliente: { nombre }, planes: conPlanes.map(mensual) });
  assert.equal(r.status, 201, r.texto);
  return r.json;
};
const cuotasDelMes = async () => (await admin.get(`/api/socios/cuotas?mes=${mes}`)).json;
// Saca la cuota que le nació al darlo de alta: queda como el que todavía no vino.
const sinCuota = async (socio) => {
  const [ventaId] = new Set(socio.cuotas.map((c) => c.venta_id));
  const r = await admin.del(`/api/socios/${socio.id}/vino/${ventaId}`);
  assert.equal(r.status, 200, r.texto);
  return ventaId;
};

test('cuándo se cobra la cuota lo elige el admin, y de partida es todos los meses', async () => {
  assert.deepEqual((await admin.get('/api/socios/cobro-cuotas')).json, { si_viene: false });
  assert.equal((await recepcion.put('/api/socios/cobro-cuotas', { si_viene: true })).status, 403);
  assert.equal((await admin.put('/api/socios/cobro-cuotas', { si_viene: 'si' })).status, 400);
  const socio = await alta('Ana Antes', [planes.BJJ]);
  assert.equal((await admin.post(`/api/socios/${socio.id}/vino`, { mes })).status, 400, 'sin el modo, la cuota nace sola');
  const r = await admin.put('/api/socios/cobro-cuotas', { si_viene: true });
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual((await recepcion.get('/api/socios/cobro-cuotas')).json, { si_viene: true });
  assert.equal((await otro.get('/api/socios/cobro-cuotas')).json.si_viene, false, 'es de cada negocio');
});

test('"No vino" saca la cuota sin cobrar: el socio queda al día, sin cuota del mes, y no vuelve a nacer sola', async () => {
  const lucia = await alta('Lucía Combo', [planes.BJJ, planes.MMA]);
  assert.equal(lucia.deuda, 80000, 'el que se anota vino: el alta arma la cuota');
  const ventaId = await sinCuota(lucia);

  const ficha = (await admin.get(`/api/socios/${lucia.id}`)).json;
  assert.deepEqual([ficha.situacion, ficha.deuda, ficha.sin_cuota_del_mes], ['al_dia', 0, true]);
  assert.equal((await admin.get(`/api/ventas/${ventaId}`)).json.estado, 'anulada', 'la venta queda en la papelera');

  const delMes = await cuotasDelMes();
  assert.equal(delMes.si_viene, true);
  assert.ok(!delMes.cuotas.some((c) => c.socio_id === lucia.id), 'no se vuelve a armar sola');
  const suya = delMes.sin_venir.find((s) => s.id === lucia.id);
  assert.deepEqual(suya?.planes, ['BJJ', 'MMA']);
});

test('"Vino" le arma la cuota del mes, una sola vez, con el combo', async () => {
  const pedro = await alta('Pedro Vino', [planes.BJJ, planes.MMA]);
  await sinCuota(pedro);
  assert.equal((await admin.post(`/api/socios/${pedro.id}/vino`, { mes: dia(40).slice(0, 7) })).status, 400, 'un mes que no llegó');
  assert.equal((await admin.post(`/api/socios/${pedro.id}/vino`, { mes: '2026-13' })).status, 400);
  assert.equal((await otro.post(`/api/socios/${pedro.id}/vino`, { mes })).status, 404, 'otro negocio no lo ve');

  const r = await recepcion.post(`/api/socios/${pedro.id}/vino`, { mes });
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.deuda, 80000);
  assert.equal(r.json.cuotas_impagas, 1, 'una cuota con los dos planes');
  assert.equal((await admin.post(`/api/socios/${pedro.id}/vino`, { mes })).status, 409, 'ya la tiene');
  assert.ok(!(await cuotasDelMes()).sin_venir.some((s) => s.id === pedro.id));

  // Cobrada, ya no se saca.
  const cuenta = (await admin.get('/api/cuentas-tesoreria')).json[0];
  const cobro = await admin.post(`/api/socios/${pedro.id}/cobros`, { cuenta_tesoreria_id: cuenta.id });
  assert.equal(cobro.status, 201, cobro.texto);
  const [ventaId] = new Set(r.json.cuotas.map((c) => c.venta_id));
  assert.equal((await admin.del(`/api/socios/${pedro.id}/vino/${ventaId}`)).status, 400);
});

test('una clase en la lista también cuenta como que vino', async () => {
  const marta = await alta('Marta Clase', [planes.BJJ]);
  await sinCuota(marta);
  const bjj = (await admin.post('/api/actividades', { nombre: 'BJJ', color: 'violeta' })).json.id;
  const [clase] = (await admin.post('/api/clases', { actividad_id: bjj, dias: [diaSemana(hoy)], desde: '19:00', hasta: '20:30' })).json;
  const r = await recepcion.post(`/api/clases/${clase.id}/fechas/${hoy}/asistencias`, { socio_id: marta.id });
  assert.equal(r.status, 201, r.texto);
  const ficha = (await admin.get(`/api/socios/${marta.id}`)).json;
  assert.equal(ficha.deuda, 60000);
  // Otra clase el mismo mes no arma otra.
  await recepcion.post(`/api/clases/${clase.id}/fechas/${hoy}/asistencias`, { socio_id: marta.id });
  assert.equal((await admin.get(`/api/socios/${marta.id}`)).json.deuda, 60000);
});

test('uno que ya venía (Lo que ya tenías) debe lo que terminó; el período de hoy espera a que venga', async () => {
  const r = await admin.post('/api/socios', { cliente: { nombre: 'Rita Venía' }, planes: [mensual(planes.BJJ)], fecha_alta: dia(-200), proxima_cuota: dia(-40) });
  assert.equal(r.status, 201, r.texto);
  assert.equal(r.json.deuda, 60000, 'un período vencido entero, no el de hoy');
  assert.equal(new Set(r.json.cuotas.map((c) => c.venta_id)).size, 1);
});

test('volver a todos los meses le arma a cada uno la del período de hoy, nada de antes', async () => {
  const juan = await alta('Juan Vuelve', [planes.BJJ]);
  await sinCuota(juan);
  const r = await admin.put('/api/socios/cobro-cuotas', { si_viene: false });
  assert.equal(r.status, 200, r.texto);
  const delMes = await cuotasDelMes();
  assert.equal(delMes.si_viene, false);
  assert.deepEqual(delMes.sin_venir, []);
  const suyas = delMes.cuotas.filter((c) => c.socio_id === juan.id);
  assert.equal(suyas.length, 1);
  assert.equal(suyas[0].importe, 60000);
  assert.equal((await admin.get(`/api/socios/${juan.id}`)).json.deuda, 60000, 'solo la de este período');
});
