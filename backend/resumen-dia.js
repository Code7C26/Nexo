/**
 * resumen-dia.js
 * El resumen del día por mail (hist. §238, punto 10 del plan de handoff.md):
 * lo que vendiste, dónde entró la plata, los gastos y lo que hay que mirar
 * mañana, a la hora que elige cada admin.
 *
 * Como Square (docs/investigaciones/investigacion-resumen-del-dia.md): sale
 * solo los días con movimiento y compara contra el mismo día de la semana
 * pasada. Los números vienen ya calculados por server.js con las mismas
 * funciones del Resumen; acá solo se arman las frases, sin tocar la base.
 */

const pesos = (n) => `$ ${Number(n ?? 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const numero = (n) => Number(n ?? 0).toLocaleString('es-AR', { maximumFractionDigits: 2 });
const contar = (n, uno, varios) => `${numero(n)} ${n === 1 ? uno : varios}`;
const porcentaje = (parte, total) => (total > 0 ? Math.round((parte / total) * 100) : null);
const conPorcentaje = (parte, total) => {
  const pct = porcentaje(parte, total);
  return pct === null ? pesos(parte) : `${pesos(parte)} · ${pct} %`;
};
const unidades = (n) => (Number.isInteger(n) ? contar(n, 'unidad', 'unidades') : numero(n));

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const diaDe = (iso) => DIAS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const fechaLarga = (iso) => `${diaDe(iso)} ${Number(iso.slice(8))} de ${MESES[Number(iso.slice(5, 7)) - 1]}`;

// Si hubo algo que contar: una venta, un cobro o un gasto.
export const huboMovimiento = ({ ventas, cobros, resultado }) =>
  ventas.cantidad_ventas > 0 || cobros.some((c) => c.importe) || resultado.gastos_operativos > 0;

function comparacion(ventas, antes, dia) {
  if (!antes.cantidad_ventas) return `El ${dia} pasado no hubo ventas.`;
  if (!ventas.cantidad_ventas) return `El ${dia} pasado habías vendido ${pesos(antes.ventas_netas)}.`;
  const cambio = Math.round((ventas.ventas_netas / antes.ventas_netas - 1) * 100);
  if (!Number.isFinite(cambio) || cambio === 0) return `Lo mismo que el ${dia} pasado (${pesos(antes.ventas_netas)}).`;
  return `Es ${Math.abs(cambio)} % ${cambio > 0 ? 'más' : 'menos'} que el ${dia} pasado (${pesos(antes.ventas_netas)}).`;
}

/**
 * Arma el mail. `datos`:
 * - negocio, hoy (AAAA-MM-DD), url (adónde lleva el botón);
 * - ventas: totales de reporteVentas del día; antes: los del mismo día de la
 *   semana pasada; resultado: calcularResultado del día;
 * - cobros: lo cobrado hoy por medio de cobro ({ nombre, importe });
 * - masVendidos: los productos del día ({ nombre, unidades, ventas });
 * - socios: { entradas } o null si el negocio no tiene socios;
 * - pendiente: { por_cobrar: { total, vencido }, sin_stock, stock_bajo }, con
 *   el stock en 0 si el negocio no lo lleva; revisar: cuántos avisos tiene
 *   "Para revisar".
 * Devuelve { asunto, titulo, parrafos, bloques, boton, pie } para plantillaMail.
 */
export function armarResumenDelDia(datos) {
  const { negocio, hoy, ventas, antes, resultado, cobros, masVendidos, socios, pendiente, revisar, url } = datos;
  const dia = diaDe(hoy);
  const vendio = ventas.cantidad_ventas > 0;

  const parrafos = [
    vendio
      ? `Vendiste ${pesos(ventas.ventas_netas)} en ${contar(ventas.cantidad_ventas, 'venta', 'ventas')}.`
      : 'Hoy no hubo ventas.',
    comparacion(ventas, antes, dia)
  ];

  const bloques = [];
  if (vendio || resultado.gastos_operativos > 0) {
    bloques.push({
      titulo: 'Cómo te fue',
      filas: [
        ...(vendio
          ? [
              { nombre: 'Ventas', valor: pesos(resultado.ventas) },
              { nombre: 'Ticket promedio', valor: pesos(ventas.ticket_promedio) },
              { nombre: 'Costo de lo vendido', valor: conPorcentaje(resultado.costo_mercaderia, resultado.ventas) },
              { nombre: 'Ganancia bruta', valor: conPorcentaje(resultado.ganancia_bruta, resultado.ventas) }
            ]
          : []),
        ...(resultado.gastos_operativos > 0
          ? [{ nombre: 'Gastos', valor: conPorcentaje(resultado.gastos_operativos, resultado.ventas) }]
          : []),
        {
          nombre: resultado.resultado >= 0 ? 'Te quedaron' : 'Perdiste',
          valor: pesos(Math.abs(resultado.resultado))
        }
      ]
    });
  }

  const cobrado = cobros.filter((c) => c.importe);
  if (cobrado.length) {
    const total = cobrado.reduce((acc, c) => acc + c.importe, 0);
    bloques.push({
      titulo: 'Dónde entró la plata',
      filas: [
        ...cobrado.map((c) => ({ nombre: c.nombre, valor: conPorcentaje(c.importe, total) })),
        ...(cobrado.length > 1 ? [{ nombre: 'Total cobrado', valor: pesos(total) }] : [])
      ]
    });
  }

  const productos = masVendidos.filter((p) => p.ventas > 0).slice(0, 3);
  if (productos.length) {
    bloques.push({
      titulo: 'Lo más vendido',
      filas: productos.map((p) => ({ nombre: p.nombre, valor: `${unidades(p.unidades)} · ${pesos(p.ventas)}` }))
    });
  }

  if (socios?.entradas) {
    bloques.push({ titulo: 'Socios', filas: [{ nombre: 'Entradas de hoy', valor: numero(socios.entradas) }] });
  }

  const mirar = [];
  if (pendiente.por_cobrar.total > 0) {
    mirar.push({
      nombre: 'Te deben',
      valor:
        pendiente.por_cobrar.vencido > 0
          ? `${pesos(pendiente.por_cobrar.total)} · ${pesos(pendiente.por_cobrar.vencido)} vencido`
          : pesos(pendiente.por_cobrar.total)
    });
  }
  if (pendiente.sin_stock) mirar.push({ nombre: 'Sin stock', valor: contar(pendiente.sin_stock, 'producto', 'productos') });
  if (pendiente.stock_bajo) mirar.push({ nombre: 'Quedan pocos', valor: contar(pendiente.stock_bajo, 'producto', 'productos') });
  if (revisar) mirar.push({ nombre: 'Para revisar en el Resumen', valor: contar(revisar, 'cosa', 'cosas') });
  if (mirar.length) bloques.push({ titulo: 'Para mirar mañana', filas: mirar });

  return {
    asunto: vendio ? `${negocio}: hoy vendiste ${pesos(ventas.ventas_netas)}` : `${negocio}: tu resumen de hoy`,
    titulo: `Tu ${fechaLarga(hoy)} en ${negocio}`,
    parrafos,
    bloques,
    boton: { texto: 'Ver el Resumen', url },
    pie: 'Te llega porque lo pediste en Configuración › Notificaciones. Desde ahí le cambiás la hora o lo apagás.'
  };
}
