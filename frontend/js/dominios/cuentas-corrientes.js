/**
 * dominios/cuentas-corrientes.js
 * Cuentas corrientes (a cobrar y a pagar). Movido tal cual desde app.js
 * (CLAUDE.md §31, Etapa B / F4); lo único que cambia es que las acciones de
 * otros dominios (fichas, cobrar, pagar) se invocan por nombre.
 *
 * A cobrar trae "Recordar" (hist. §219): el mensaje de WhatsApp armado, listo
 * para mandar, y hace cuánto se le recordó (core/recordar.js). "Más de un mes"
 * deja solo a los que deben hace más de 30 días, como el "quiénes deben" de
 * Praxia.
 */

import { celdaMovil, esc, fechaAR, money, numero } from "../core/formato.js";
import { api } from "../core/api.js";
import { filaVacia, filaVaciaFiltrada, tablaCargando } from "../core/ui.js";
import { crearFiltros } from "../core/filtros.js";
import { descargarCSV } from "../core/csv.js";
import { invocar, registrar } from "../core/registro.js";
import { icono } from "../core/iconos.js";
import { formatear } from "../core/idioma.js";
import { anotarRecordatorio, botonRecordar, preguntarSiLoMando } from "../core/recordar.js";

/* ---------- Cuentas corrientes (a cobrar y a pagar) ---------- */

// Mismo criterio de color que ESTADO_COBRO_CLASE: verde = sin urgencia,
// amarillo = empieza a atrasarse, rojo = viejo. El backend ya calcula el
// tramo por operación (server.js, tramoDeVencimiento) midiendo contra el
// vencimiento pactado — acá solo se traduce a clase/etiqueta visual. Los dos
// tramos más viejos comparten el rojo: ya son deuda vencida, la diferencia
// de cuánto la da la columna de días.
const CC_TRAMO_CLASE = {
  a_vencer: "status-cobrado",
  vencido_30: "status-pendiente",
  vencido_60: "status-vencido",
  vencido_mas: "status-vencido"
};
const CC_TRAMO_LABEL = {
  a_vencer: "A vencer",
  vencido_30: "Vencido 1-30",
  vencido_60: "Vencido 31-60",
  vencido_mas: "Vencido +60"
};

// "Vence en 5 días" / "Vencido hace 5 días" / "Vence hoy", según el signo.
// `dias` viene del backend como distancia desde el vencimiento hasta hoy.
function ccTextoDias(dias) {
  if (dias === null) return "A favor";
  if (dias === 0) return "Vence hoy";
  return dias < 0 ? `Vence en ${numero(-dias)} días` : `Vencido hace ${numero(dias)} días`;
}

// La operación "más vieja" tiene que ser la deuda más vieja, no
// simplemente operaciones[0]: si una entidad tiene una operación con
// crédito a favor (pendiente negativo, sin tramo) fechada antes que su
// deuda real, esa no cuenta para "hace cuánto que me debe".
function ccMasVieja(entidad) {
  const conDeuda = entidad.operaciones.filter((o) => o.tramo);
  return conDeuda.find((o) => o.dias === entidad.dias_max) ?? conDeuda[0] ?? entidad.operaciones[0];
}

// Vencido = vencida; todavía no = por_vencer (core/mensajes.js).
// botonRecordar escapa lo que imprime.
function celdaRecordar(e, masVieja) {
  const tipo = e.dias_max > 0 ? "vencida" : "por_vencer";
  const boton = botonRecordar({
    telefono: e.telefono,
    tipo,
    datos: { nombre: e.nombre, deuda: e.saldo, vencimiento: masVieja.vencimiento, dias: tipo === "vencida" ? e.dias_max : null },
    recordatorio: e.recordatorio,
    atributos: `data-recordar="${Number(e.id)}" data-tipo="${tipo}"`
  });
  return `<td data-label="" class="m-accion">${boton}</td>`;
}

function renderCcTabla(bodyId, lista, filtros, { tipoLabel, tipoClave, accionLabel, abrirFicha, abrirAccion, recordar = false, sinFiltro = "" }) {
  const body = document.getElementById(bodyId);
  body.innerHTML = "";
  const columnas = recordar ? 7 : 6;

  if (lista.length === 0) {
    if (filtros.filtros.length > 0) {
      body.innerHTML = filaVaciaFiltrada(columnas);
      body.querySelector(".tabla-vacia-limpiar").addEventListener("click", () => filtros.limpiar());
    } else {
      body.innerHTML = filaVacia(
        columnas,
        sinFiltro || (tipoClave === "cliente" ? "Nadie te debe: todo cobrado." : "No le debés nada a nadie: todo pagado.")
      );
    }
    return;
  }

  for (const e of lista) {
    const masVieja = ccMasVieja(e);
    // Una venta en cuotas (hist. §216) trae una fila por cuota: se cuentan ventas.
    const cuantas = new Set(e.operaciones.map((o) => o.id)).size;
    const fila = document.createElement("tr");
    fila.className = "fila-clickeable";
    fila.innerHTML = `
      <td data-label="${tipoLabel}" class="m-titulo"><button type="button" class="btn-link cc-abrir-ficha" data-id="${e.id}">${esc(e.nombre)}</button></td>
      ${celdaMovil(
        `${numero(cuantas)} operaci${cuantas === 1 ? "ón" : "ones"}`,
        ["vence", fechaAR(masVieja.vencimiento)]
      )}
      <td data-label="Deuda" class="align-right mono m-valor">${money(e.saldo)}</td>
      <td data-label="Operaciones">${numero(cuantas)}</td>
      <td data-label="Vence">${esc(fechaAR(masVieja.vencimiento))}</td>
      <td data-label="Estado" class="m-estado"><span class="status ${CC_TRAMO_CLASE[masVieja.tramo]}">${CC_TRAMO_LABEL[masVieja.tramo]}</span></td>
      ${recordar ? celdaRecordar(e, masVieja) : ""}
      <td data-label="" class="cc-chevron">${icono("chevron-right")}</td>
    `;

    const detalle = document.createElement("tr");
    detalle.className = "cc-detalle-fila";
    detalle.hidden = true;
    detalle.innerHTML = `
      <td colspan="${columnas}">
        <table class="cc-detalle">
          <tbody>
            ${e.operaciones
              .map(
                (o) => `
              <tr>
                <td data-label="Qué" class="cc-que">${esc(o.que || "—")}</td>
                <td data-label="Fecha">${esc(fechaAR(o.fecha))}</td>
                <td data-label="Vence">${esc(fechaAR(o.vencimiento))}${
                  o.cuota ? ` <span class="cc-cuota">${esc(formatear("cuota {0} de {1}", o.cuota, o.cuotas))}</span>` : ""
                }</td>
                <td data-label="Pendiente" class="align-right mono">${money(o.pendiente)}</td>
                <td data-label="Estado">${ccTextoDias(o.dias)}</td>
                <td data-label=""><button type="button" class="btn-fila cc-accion" data-id="${o.id}">${accionLabel}</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </td>`;

    fila.addEventListener("click", (ev) => {
      if (ev.target.closest("button, a")) return;
      detalle.hidden = !detalle.hidden;
      fila.classList.toggle("is-abierta", !detalle.hidden);
    });
    fila.querySelector(".cc-abrir-ficha").addEventListener("click", () => abrirFicha(e.id));

    body.appendChild(fila);
    body.appendChild(detalle);
  }

  body.querySelectorAll(".cc-accion").forEach((btn) => {
    btn.addEventListener("click", () => abrirAccion(Number(btn.dataset.id)));
  });
}

function renderCuentasCorrientes(datos) {
  const { por_cobrar, por_pagar, a_favor_clientes, a_favor_proveedores, totales } = datos;

  document.getElementById("ccPorCobrar").textContent = money(totales.por_cobrar);
  document.getElementById("ccPorPagar").textContent = money(totales.por_pagar);
  const neto = document.getElementById("ccNeto");
  neto.textContent = money(totales.neto);
  neto.classList.toggle("saldo-negativo", totales.neto < 0);
  neto.classList.toggle("ledger-ok", totales.neto >= 0);

  const notaFavorClientes = document.getElementById("ccNotaFavorClientes");
  notaFavorClientes.hidden = a_favor_clientes.length === 0;
  if (a_favor_clientes.length > 0) {
    notaFavorClientes.textContent = `A favor de ${a_favor_clientes.length} cliente(s) por ${money(totales.a_favor_clientes)} (crédito de una devolución sin reintegro): no suma a la deuda de nadie más.`;
  }
  const notaFavorProveedores = document.getElementById("ccNotaFavorProveedores");
  notaFavorProveedores.hidden = a_favor_proveedores.length === 0;
  if (a_favor_proveedores.length > 0) {
    notaFavorProveedores.textContent = `A favor de ${a_favor_proveedores.length} proveedor(es) por ${money(totales.a_favor_proveedores)}: no compensa la deuda con otro proveedor.`;
  }

  renderCcTabla(
    "ccCobrarBody",
    filtrosCcCobrar.aplicar(por_cobrar).filter((e) => !soloMasDeUnMes || e.dias_max > 30),
    filtrosCcCobrar,
    {
      tipoLabel: "Cliente",
      tipoClave: "cliente",
      accionLabel: "Cobrar",
      abrirFicha: (id) => invocar("abrirFicha:cliente", id),
      abrirAccion: (id) => invocar("cobrar:venta", id),
      recordar: true,
      sinFiltro: soloMasDeUnMes ? "Nadie te debe hace más de un mes." : ""
    }
  );
  renderCcTabla(
    "ccPagarBody",
    filtrosCcPagar.aplicar(por_pagar),
    filtrosCcPagar,
    {
      tipoLabel: "Proveedor",
      tipoClave: "proveedor",
      accionLabel: "Pagar",
      abrirFicha: (id) => invocar("abrirFicha:proveedor", id),
      abrirAccion: (id) => invocar("pagar:compra", id)
    }
  );
}

// "Más de un mes": los que deben hace más de 30 días.
let soloMasDeUnMes = false;
document.getElementById("ccCobrarCuanto").addEventListener("click", (e) => {
  const boton = e.target.closest("[data-cuanto]");
  if (!boton) return;
  soloMasDeUnMes = boton.dataset.cuanto === "mes";
  for (const b of e.currentTarget.querySelectorAll("[data-cuanto]")) b.setAttribute("aria-pressed", String(b === boton));
  renderCuentasCorrientes(ccUltimaRespuesta);
});

// Recordar abre WhatsApp (el enlace); si se mandó, acá se anota, y la fila
// dice "Le recordaste hoy".
document.getElementById("ccCobrarBody").addEventListener("click", async (e) => {
  const enlace = e.target.closest("[data-recordar]");
  if (!enlace) return;
  if (!(await preguntarSiLoMando(enlace))) return;
  const id = Number(enlace.dataset.recordar);
  const recordatorio = await anotarRecordatorio(id, enlace.dataset.tipo);
  const cliente = ccUltimaRespuesta.por_cobrar.find((c) => c.id === id);
  if (!recordatorio || !cliente) return;
  cliente.recordatorio = recordatorio;
  renderCuentasCorrientes(ccUltimaRespuesta);
});

function filtrarCcCobrar() {
  renderCuentasCorrientes(ccUltimaRespuesta);
}
function filtrarCcPagar() {
  renderCuentasCorrientes(ccUltimaRespuesta);
}

const filtrosCcCobrar = crearFiltros(
  "filtrosCcCobrar",
  [
    { clave: "nombre", etiqueta: "Cliente", tipo: "texto" },
    { clave: "saldo", etiqueta: "Deuda", tipo: "numero" },
    { clave: "dias_max", etiqueta: "Días vencido", tipo: "numero" }
  ],
  filtrarCcCobrar
);

const filtrosCcPagar = crearFiltros(
  "filtrosCcPagar",
  [
    { clave: "nombre", etiqueta: "Proveedor", tipo: "texto" },
    { clave: "saldo", etiqueta: "Deuda", tipo: "numero" },
    { clave: "dias_max", etiqueta: "Días vencido", tipo: "numero" }
  ],
  filtrarCcPagar
);

// Guarda la última respuesta cruda del endpoint para que los filtros y el
// orden (que solo tocan una de las dos tablas) puedan re-renderizar sin
// pedir los datos de nuevo — es una foto de hoy, no cambia entre filtros.
let ccUltimaRespuesta = {
  por_cobrar: [],
  por_pagar: [],
  a_favor_clientes: [],
  a_favor_proveedores: [],
  totales: { por_cobrar: 0, por_pagar: 0, a_favor_clientes: 0, a_favor_proveedores: 0, neto: 0 }
};

async function cargarCuentasCorrientes() {
  tablaCargando("ccCobrarBody", 7);
  tablaCargando("ccPagarBody", 6);
  const datos = await api("/api/cuentas-corrientes");
  ccUltimaRespuesta = datos;
  renderCuentasCorrientes(datos);
}

// Cuentas corrientes tiene dos tablas independientes (a cobrar y a pagar), así
// que lleva un botón por panel y no uno por vista. Cada lista es plana: las
// filas expandibles (.cc-detalle) son un detalle del render, no de los datos.
const COLUMNAS_CSV_CC = (tipoLabel) => [
  { titulo: tipoLabel, valor: (e) => e.nombre },
  { titulo: "Teléfono", valor: (e) => e.telefono },
  { titulo: "Email", valor: (e) => e.email },
  { titulo: "Saldo", valor: (e) => e.saldo },
  { titulo: "Operaciones pendientes", valor: (e) => e.operaciones?.filter((o) => o.pendiente > 0).length ?? 0 },
  // La operación pendiente que vence primero: las operaciones vienen
  // ordenadas por vencimiento ascendente desde el backend.
  { titulo: "Vence", valor: (e) => e.operaciones?.find((o) => o.pendiente > 0)?.vencimiento ?? "" },
  { titulo: "Días vencido", valor: (e) => e.dias_max }
];

document.getElementById("btnExportarCcCobrar").addEventListener("click", () => {
  descargarCSV(
    "nexo-cuentas-por-cobrar",
    COLUMNAS_CSV_CC("Cliente"),
    filtrosCcCobrar.aplicar(ccUltimaRespuesta?.por_cobrar ?? [])
  );
});

document.getElementById("btnExportarCcPagar").addEventListener("click", () => {
  descargarCSV(
    "nexo-cuentas-por-pagar",
    COLUMNAS_CSV_CC("Proveedor"),
    filtrosCcPagar.aplicar(ccUltimaRespuesta?.por_pagar ?? [])
  );
});

// Lo recargan las demás operaciones con recargar("cuentasCorrientes").
registrar("cargar:cuentasCorrientes", cargarCuentasCorrientes);
