// Negocios de ejemplo para mostrar Nexo: `npm run demo -- --url <url> --email <mail>`.
//
// Suma a una cuenta que ya existe un negocio de cada tipo (indumentaria,
// mafaldas con producción, gimnasio, servicios y carnicería), con semanas de
// historia para que el Resumen y los reportes tengan qué mostrar. Como el seed
// (scripts/seed.mjs), todo entra por la API HTTP. Los negocios en sí están en
// backend/negocios-de-ejemplo.js, que también usa "Probar sin registrarse".
//
// Uso:
//   --url <url>        el servidor (por defecto, el de Nexo).
//   --email <mail>     la cuenta. La contraseña se pide al correr, sin mostrarla
//                      (o NEXO_DEMO_CLAVE).
//   --solo <clave>     uno solo: lola, mafaldas, gimnasio, clima o carniceria.
//   --venta-con-costos no arma negocios: suma a "Lola Indumentaria", que ya
//                      existe, la venta con packaging, crédito en cuotas y
//                      envío que muestra "Adónde fue la plata" (hist. §180).
//   --sin-talles       no arma negocios: a "Lola Indumentaria", que ya existe,
//                      le saca las variantes a cada producto que las tenga
//                      (POST /api/productos/:id/sin-variantes), sin tocar nada
//                      más.
//   --rehacer          arma los negocios de nuevo, con la historia hasta hoy,
//                      y da de baja los viejos con el mismo nombre (y los de
//                      --baja): se borran a los 30 días. Para dejar la cuenta
//                      de los que presentan como recién armada. A los viejos
//                      les desconecta Mercado Pago, Mercado Libre y Tienda
//                      Nube, que después se conectan en los nuevos.
//   --baja <nombre>    con --rehacer, otro negocio viejo para dar de baja (uno
//                      de ejemplo al que se le cambió el nombre). Se repite.
//
// La cuenta tiene que estar en un negocio con el plan Pro: sumar negocios es
// de Pro, y el nuevo nace con el plan del que se está usando. Un negocio que ya
// existe con el mismo nombre se saltea, así que volver a correrlo no duplica.
// Con --rehacer, los nuevos se arman antes de dar de baja los viejos: si algo
// falla a mitad, la cuenta no queda sin ejemplos. Crear y dar de baja tienen un
// tope de 5 por hora cada uno.
import { parseArgs } from 'node:util';

import { NEGOCIOS, armarNegocio, clienteDeApi, sumarVentaConCostos } from '../backend/negocios-de-ejemplo.js';

async function conectar(url, email, password) {
  const api = clienteDeApi(url);
  await api.post('/api/auth/login', { email, password });
  return api;
}

// La contraseña sin que se vea en la pantalla ni quede en el historial.
function pedirClave(pregunta) {
  if (process.env.NEXO_DEMO_CLAVE) return Promise.resolve(process.env.NEXO_DEMO_CLAVE);
  process.stdout.write(pregunta);
  const entrada = process.stdin;
  entrada.setRawMode(true);
  entrada.resume();
  entrada.setEncoding('utf8');
  return new Promise((resolver) => {
    let clave = '';
    entrada.on('data', function leer(texto) {
      for (const letra of texto) {
        if (letra === '\r' || letra === '\n') {
          entrada.setRawMode(false);
          entrada.pause();
          entrada.off('data', leer);
          process.stdout.write('\n');
          return resolver(clave);
        }
        if (letra === '\u0003') process.exit(1);
        if (letra === '\u007f' || letra === '\b') clave = clave.slice(0, -1);
        else clave += letra;
      }
    });
  });
}

/* ---------- Principal ---------- */

async function principal() {
  const { values: op } = parseArgs({
    options: {
      url: { type: 'string', default: 'https://nexosystem.duckdns.org' },
      email: { type: 'string' },
      solo: { type: 'string' },
      'venta-con-costos': { type: 'boolean' },
      'sin-talles': { type: 'boolean' },
      rehacer: { type: 'boolean' },
      baja: { type: 'string', multiple: true, default: [] }
    }
  });
  if (!op.email) throw new Error('Indicá la cuenta con --email <mail>.');
  if (op.solo && !Object.hasOwn(NEGOCIOS, op.solo)) throw new Error(`--solo es uno de: ${Object.keys(NEGOCIOS).join(', ')}.`);
  if (op.baja.length && !op.rehacer) throw new Error('--baja va con --rehacer.');

  const password = await pedirClave(`Contraseña de ${op.email}: `);
  const api = await conectar(op.url, op.email, password);
  // Los que ya se están dando de baja no cuentan: ni se saltean ni se rehacen.
  const negocios = (await api.get('/api/negocios')).filter((negocio) => !negocio.se_borra);
  if (op['venta-con-costos'] || op['sin-talles']) {
    const lola = negocios.find((negocio) => negocio.nombre === NEGOCIOS.lola.nombre);
    if (!lola) throw new Error(`La cuenta no tiene "${NEGOCIOS.lola.nombre}".`);
    await api.post(`/api/negocios/${lola.id}/entrar`);
    if (op['sin-talles']) {
      for (const producto of (await api.get('/api/productos')).filter((p) => p.tiene_variantes)) {
        const r = await api.post(`/api/productos/${producto.id}/sin-variantes`);
        console.log(`${producto.nombre}: sin variantes, ${r.stock} en stock.`);
      }
      console.log(`Listo: ${lola.nombre} se vende sin talles.`);
      return;
    }
    const venta = await sumarVentaConCostos(api);
    console.log(`Listo: la venta #${venta.id} en ${lola.nombre}. Abrila en Ventas para ver adónde fue la plata.`);
    return;
  }
  const claves = op.solo ? [op.solo] : Object.keys(NEGOCIOS);
  const nombres = claves.map((clave) => NEGOCIOS[clave].nombre);
  const viejos = op.rehacer ? negocios.filter((negocio) => nombres.includes(negocio.nombre) || op.baja.includes(negocio.nombre)) : [];
  const faltan = op.baja.filter((nombre) => !negocios.some((negocio) => negocio.nombre === nombre));
  if (faltan.length) throw new Error(`La cuenta no tiene ${faltan.map((nombre) => `"${nombre}"`).join(' ni ')}.`);
  if (viejos.length > 5) throw new Error(`Son ${viejos.length} para dar de baja y el tope es de 5 por hora: usá --solo.`);
  // Con la sesión parada en uno de los viejos, el nuevo nacería ahí; se arma
  // desde un negocio que se queda.
  const base = negocios.find((negocio) => !viejos.includes(negocio));
  if (viejos.length && !base) throw new Error('La cuenta necesita otro negocio, que se quede, para armar los nuevos desde ahí.');

  const existentes = new Set(negocios.filter((negocio) => !viejos.includes(negocio)).map((negocio) => negocio.nombre));
  for (const [indice, clave] of claves.entries()) {
    const { nombre } = NEGOCIOS[clave];
    if (existentes.has(nombre)) {
      console.log(`- ${nombre}: ya existe, lo salteo.`);
      continue;
    }
    if (base) await api.post(`/api/negocios/${base.id}/entrar`);
    process.stdout.write(`- ${nombre}: creando… `);
    const resumen = await armarNegocio(api, clave, { semilla: 1000 + indice });
    console.log(`listo (${resumen}).`);
  }

  for (const viejo of viejos) {
    await api.post(`/api/negocios/${viejo.id}/entrar`);
    // En baja sigue figurando conectado, y Nexo no deja conectar la misma
    // cuenta en otro negocio: se suelta antes, para pasarla al nuevo.
    for (const plataforma of ['mercadopago', 'mercadolibre', 'tiendanube']) {
      try {
        await api.post(`/api/integraciones/${plataforma}/desconectar`);
        console.log(`- El viejo "${viejo.nombre}": ${plataforma} desconectado, para conectarlo en el nuevo.`);
      } catch (err) {
        if (!err.message.includes('Primero conectá')) throw err;
      }
    }
    await api.post('/api/negocio/baja', { nombre: viejo.nombre, password });
    console.log(`- El viejo "${viejo.nombre}" (#${viejo.id}): dado de baja, se borra en 30 días.`);
  }
  if (base) await api.post(`/api/negocios/${base.id}/entrar`);
  console.log('Listo. Cambiá de negocio con el selector de arriba del menú.');
}

principal().catch((err) => {
  console.error(`\ndemo: ${err.message}`);
  process.exitCode = 1;
});
