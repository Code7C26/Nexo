/**
 * dominios/socios.js
 * Socios, planes, descuentos, cuotas e ingreso (CLAUDE.md §29, hist. §74 y
 * §75): el módulo `socios`, que cualquier negocio puede prender y que el
 * gimnasio trae prendido.
 *
 * Pantallas sobre las rutas de server.js, sección "Socios, planes y cuotas":
 * - Ingreso (#/ingreso): la recepción busca al que llega. Al día, el ingreso
 *   se anota solo; si debe, se ve cuánto y se cobra ahí o se lo deja pasar.
 *   Arriba, los que esperan en la pantalla de entrada (dominios/entrada.js,
 *   hist. §144), que es otra ventana de este navegador y avisa al instante.
 * - Socios (#/socios): la lista, y el alta como página aparte (#/socios/nuevo),
 *   con uno o varios planes y la duración de cada uno.
 * - La ficha de un socio: sus planes (duración, dejar, reactivar, sumar otro),
 *   su descuento a mano, el cobro, sus cuotas y sus ingresos.
 * - Planes (#/planes-socio, solo admin): cada plan con sus duraciones y
 *   precios, y en otra pestaña (#/planes-socio/descuentos) los descuentos y
 *   combos. Estaban en Configuración; se mudaron al menú (hist. §76).
 *
 * No hay circuito propio: cada cuota es una venta del servicio del plan, así
 * que después de cobrar o dar de alta se recargan ventas, caja y cuentas
 * corrientes como en cualquier otra venta. Los descuentos los calcula el
 * servidor: la pantalla pide una cotización antes de confirmar.
 */

import { ICONO_TACHO, badge, botonEditarFila, camposFicha, celdaMovil, esAdmin, esc, fechaAR, fechaHoraAR, hoyISO, money } from "../core/formato.js";
import { avisar, confirmar, filaVacia, tablaCargando } from "../core/ui.js";
import { api, refrescar } from "../core/api.js";
import { icono } from "../core/iconos.js";
import { alEntrarEnVista, invocar, recargar, registrar } from "../core/registro.js";
import { mostrarVista } from "../core/router.js";
import { moduloActivo } from "../core/negocio.js";
import { limpiarError, limpiarErrores, marcarError } from "../core/campos.js";
import { LOCALE } from "../core/idioma.js";
import { botonesDeMedios, cargarMediosDeCobro, confirmarCobroConMedio } from "../core/cobro-medio.js";

const MAX_RESULTADOS = 8;
const MAX_MESES = 36;
// Los mismos nombres que nombreDuracion() de server.js, para lo que se está
// escribiendo en el formulario y todavía no se guardó.
const NOMBRES_DURACION = { 1: "Mensual", 2: "Bimestral", 3: "Trimestral", 4: "Cuatrimestral", 6: "Semestral", 12: "Anual" };
// Lo que propone "Agregar otra duración", en este orden, si no está.
const DURACIONES_SUGERIDAS = [1, 3, 6, 12, 2, 4];

// Cómo se ve la situación de un socio (conSituacion() en server.js): verde lo
// resuelto, rojo lleno lo urgente, azul lo que todavía no empezó y gris la baja.
const SITUACION = {
  al_dia: { texto: "Al día", clase: "status-cobrado" },
  debe: { texto: "Debe", clase: "status-vencido" },
  por_empezar: { texto: "Por empezar", clase: "status-info" },
  baja: { texto: "De baja", clase: "" }
};

let socios = [];
let planes = [];
let descuentos = [];
let cuentas = [];
let medios = [];
let clientesLibres = [];
let ingresosHoy = [];
let filtro = "activos";
let fichaSocio = null;

const conMouse = () => window.matchMedia("(pointer: fine)").matches;
const normalizar = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
const soloDigitos = (s) => String(s ?? "").replace(/\D/g, "");
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const horaDe = (fechaHora) => fechaHoraAR(fechaHora).slice(-5);
const porcentaje = (n) => `${n.toLocaleString(LOCALE)}%`;
const duracionDe = (meses) => NOMBRES_DURACION[meses] ?? (meses % 12 === 0 ? `${meses / 12} años` : `${meses} meses`);
const planesActivos = (s) => s.planes.filter((p) => p.estado === "activa");
const opcionesActivas = (plan) => plan.opciones.filter((o) => o.activo);
const planesOfrecidos = () => planes.filter((p) => p.activo && opcionesActivas(p).length > 0);
const valorDescuento = (select) => (select.value ? Number(select.value) : null);

// Mientras se espera al servidor el control queda deshabilitado: un doble
// click en "Cobrar" no puede cobrar dos veces.
async function enviando(control, fn) {
  control.disabled = true;
  try {
    return await fn();
  } finally {
    control.disabled = false;
  }
}

/* ---------- Fechas de los períodos (espejo de server.js) ---------- */

// La misma fecha n meses después, o el último día del mes si no lo tiene:
// sumarMeses() de server.js, para anticipar qué período se va a cobrar.
function sumarMeses(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, ultimo))).toISOString().slice(0, 10);
}

function sumarDias(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// El primer período que se cobra: el que contiene la fecha de alta o, si el
// alta es de antes, el de hoy (cobrar_desde en schema.sql).
function primerPeriodo(alta, meses, hoy) {
  const cobrarDesde = alta > hoy ? alta : hoy;
  for (let k = 0; k < 400 * meses; k += meses) {
    const hasta = sumarDias(sumarMeses(alta, k + meses), -1);
    if (hasta >= cobrarDesde) return { desde: sumarMeses(alta, k), hasta };
  }
  return null;
}

/* ---------- Cargas ---------- */

async function cargarSocios() {
  socios = await api("/api/socios", { error: "No se pudieron cargar los socios." });
}

async function cargarPlanes() {
  planes = await api("/api/planes-socio", { error: "No se pudieron cargar los planes." });
}

async function cargarDescuentos() {
  descuentos = await api("/api/descuentos-socio", { error: "No se pudieron cargar los descuentos." });
}

// Los medios de cobro para los botones (hist. §215) y las cuentas donde puede
// entrar la plata. Se traen acá y no de core/maestros.js: Caja las carga al
// arrancar, pero un deep-link a #/ingreso puede llegar antes.
async function cargarCuentas() {
  const [todas, activos] = await Promise.all([api("/api/cuentas-tesoreria", { error: "No se pudieron cargar las cuentas." }), cargarMediosDeCobro()]);
  cuentas = todas.filter((c) => c.activa !== 0 && c.activa !== false);
  medios = activos;
}

async function cargarIngresosHoy() {
  ingresosHoy = await api("/api/socios/ingresos", { error: "No se pudieron cargar los ingresos de hoy." });
}

// Lo que cambia en el resto de Nexo cuando se cobra o se da de alta: la cuota
// es una venta en la cuenta corriente del cliente, y el cobro entra a caja.
const recargarOtrasVistas = () => recargar("ventas", "caja", "clientes", "cuentasCorrientes", "cuotas");

/* ---------- Textos compartidos ---------- */

// Los planes que hace (o hacía, si está de baja), para la lista y la recepción.
function nombresDePlanes(s) {
  const activos = planesActivos(s);
  return (activos.length ? activos : s.planes).map((p) => p.plan).join(", ");
}

function duracionesDePlanes(s) {
  const activos = planesActivos(s);
  return (activos.length ? activos : s.planes).map((p) => p.duracion).join(" · ");
}

// La línea de la cuota que acompaña a la situación, en la lista y en la ficha.
function textoCuota(s) {
  if (s.situacion === "baja") return s.fecha_baja ? `De baja desde el ${fechaAR(s.fecha_baja)}` : "De baja";
  if (s.situacion === "debe") return s.debe_desde === hoyISO() ? "Vence hoy" : `Vencida el ${fechaAR(s.debe_desde)}`;
  if (s.situacion === "por_empezar") return `Empieza el ${fechaAR(s.empieza)}`;
  if (s.sin_cuota_del_mes) return "Sin cuota este mes";
  return s.al_dia_hasta ? `Hasta el ${fechaAR(s.al_dia_hasta)}` : "—";
}

const badgeSituacion = (s) => badge(SITUACION[s.situacion].clase, SITUACION[s.situacion].texto).html;

// Cómo se dice un descuento: un porcentaje, o el combo con su precio por mes
// (el porcentaje con que lo reparte entre los planes no le dice nada a nadie).
const textoDescuento = (d) =>
  d.precio_combo != null ? `${d.nombre}, ${money(d.precio_combo)} por mes` : `−${porcentaje(d.porcentaje)} · ${d.nombre}`;

// Un precio con su descuento: el de lista tachado, el final y de dónde sale.
// Un combo de precio fijo no se reparte a la vista ($43.636,36 de BJJ no le
// dice nada a nadie): el plan muestra su precio y la promo, lo que cuestan
// juntos.
function precioConDescuento(lista, precio, descuento) {
  if (!descuento) return `<span class="cotizacion-precio"><strong class="mono">${money(precio)}</strong></span>`;
  const etiqueta = textoDescuento(descuento);
  if (descuento.precio_combo != null) {
    return `
    <span class="cotizacion-precio">
      <strong class="mono">${money(lista)}</strong>
      <span class="cotizacion-descuento">${esc(etiqueta)}</span>
    </span>`;
  }
  return `
    <span class="cotizacion-precio">
      <s class="mono">${money(lista)}</s> <strong class="mono">${money(precio)}</strong>
      <span class="cotizacion-descuento">${esc(etiqueta)}</span>
    </span>`;
}

// Las líneas de una cotización (POST /api/socios/cotizacion): cada plan con su
// duración, su primer período y su precio con descuento, y los planes que ya
// tenía y cambian de descuento (un combo que se completa).
function lineasCotizacion(cotizacion, desde) {
  const hoy = hoyISO();
  const lineas = cotizacion.lineas.map((l) => {
    const periodo = desde ? primerPeriodo(desde, l.meses, hoy) : null;
    const meta = periodo ? `${l.duracion}, del ${fechaAR(periodo.desde)} al ${fechaAR(periodo.hasta)}` : l.duracion;
    const precio = precioConDescuento(l.precio_lista, l.precio, l.descuento);
    return `
    <li class="cotizacion-linea">
      <span class="cotizacion-plan">${esc(l.plan)}<span class="cotizacion-meta">${esc(meta)}</span></span>
      ${precio}
    </li>`;
  });
  const cambian = cotizacion.cambian.map((c) => {
    const texto = c.descuento
      ? `Desde su próxima cuota tiene ${textoDescuento(c.descuento)}`
      : "Desde su próxima cuota deja de tener descuento";
    return `
    <li class="cotizacion-linea cotizacion-cambia">
      <span class="cotizacion-plan">${esc(c.plan)}<span class="cotizacion-meta">${esc(texto)}</span></span>
      <span class="cotizacion-precio"><strong class="mono">${money(c.descuento?.precio_combo != null ? c.precio_lista : c.precio)}</strong></span>
    </li>`;
  });
  return [...lineas, ...cambian].join("");
}

function opcionesDescuento(lista) {
  const opciones = lista.map((d) => `<option value="${d.id}">${esc(d.nombre)} (${esc(porcentaje(d.porcentaje))})</option>`);
  return `<option value="">Sin descuento</option>${opciones.join("")}`;
}

/* ---------- Búsqueda (lista e ingreso) ---------- */

// Con números: el número de socio exacto o el DNI. Con letras: cada palabra
// tiene que estar en el nombre, sin importar acentos ni mayúsculas.
function coincide(socio, consulta) {
  const q = normalizar(consulta).trim();
  if (!q) return true;
  if (/^[\d\s.-]+$/.test(q)) {
    const digitos = soloDigitos(q);
    return String(socio.numero) === digitos || soloDigitos(socio.documento).includes(digitos);
  }
  const nombre = normalizar(socio.nombre);
  return q.split(/\s+/).every((palabra) => nombre.includes(palabra));
}

// Primero el número exacto y los nombres que empiezan con lo escrito.
function ordenarCoincidencias(lista, consulta) {
  const q = normalizar(consulta).trim();
  const peso = (s) => {
    if (String(s.numero) === soloDigitos(q)) return 0;
    if (normalizar(s.nombre).startsWith(q)) return 1;
    return s.situacion === "baja" ? 3 : 2;
  };
  return [...lista].sort((a, b) => peso(a) - peso(b) || a.nombre.localeCompare(b.nombre, "es"));
}

/* ---------- Lista de socios ---------- */

const sociosBuscar = document.getElementById("sociosBuscar");
const sociosFiltro = document.getElementById("sociosFiltro");

// "Deben" es todo el que tiene deuda, también si está de baja: lo que debe
// sigue en su cuenta, y si no la cifra de arriba no cerraría con la lista.
const FILTROS = {
  activos: (s) => s.situacion !== "baja",
  debe: (s) => s.deuda > 0,
  al_dia: (s) => s.situacion === "al_dia",
  no_vienen: (s) => s.situacion !== "baja" && diasSinVenir(s) >= DIAS_NO_VIENE,
  dejaron: (s) => Boolean(s.parece_que_dejo),
  baja: (s) => s.situacion === "baja"
};

// "No vienen" (hist. §203): socios activos que hace dos semanas o más no
// entran, contando desde su último ingreso (o desde el alta, si nunca vino).
// Para llamarlos antes de que se den de baja.
const DIAS_NO_VIENE = 15;
function diasSinVenir(s) {
  const desde = s.ultimo_ingreso ? s.ultimo_ingreso.slice(0, 10) : s.fecha_alta;
  return Math.floor((new Date(`${hoyISO()}T12:00:00Z`) - new Date(`${desde}T12:00:00Z`)) / 86400000);
}
// "Parece que dejó" (hist. §204): lo arma el servidor (30 días sin venir y la
// cuota de un mes que no vino, sin pagar). El dueño decide en la ficha.
function textoDejo(s) {
  const d = s.parece_que_dejo;
  // Un combo de antes de hist. §208 son dos ventas del mismo período: un mes.
  const cuotas = [...new Set(d.cuotas.map((c) => c.desde))].map(fechaAR).join(", ");
  return `Parece que dejó: ${d.vino ? `no viene desde el ${fechaAR(d.desde)}` : "nunca vino"} y debe la cuota del ${cuotas}`;
}

// Sin el ingreso (hist. §233) nadie anota quién entra: no se dice.
function textoSinVenir(s) {
  if (!moduloActivo("ingreso")) return "";
  const dias = diasSinVenir(s);
  if (dias < DIAS_NO_VIENE) return "";
  const meses = Math.round(dias / 30);
  const cuanto = dias < 45 ? `${dias} días` : meses < 12 ? `${meses} meses` : "más de un año";
  return s.ultimo_ingreso ? `Hace ${cuanto} que no viene` : `No vino desde el alta, hace ${cuanto}`;
}

function renderLista() {
  const activos = socios.filter((s) => s.situacion !== "baja");
  document.getElementById("sociosActivos").textContent = activos.length;
  document.getElementById("sociosAlDia").textContent = activos.filter((s) => s.situacion === "al_dia").length;
  document.getElementById("sociosDeben").textContent = socios.filter((s) => s.deuda > 0).length;
  document.getElementById("sociosDeuda").textContent = money(socios.reduce((acc, s) => acc + s.deuda, 0));

  const body = document.getElementById("sociosBody");
  if (socios.length === 0) {
    const texto =
      planes.length > 0 || !esAdmin()
        ? "Todavía no hay socios."
        : "Todavía no hay socios. Primero creá un plan en Socios → Planes y después dalos de alta acá.";
    body.innerHTML = filaVacia(6, texto, { accionTexto: "+ Nuevo socio", accionId: "btnNuevoSocio" });
    return;
  }
  const consulta = sociosBuscar.value.trim();
  const filtrados = socios.filter((s) => FILTROS[filtro](s) && coincide(s, consulta));
  const visibles = consulta ? ordenarCoincidencias(filtrados, consulta) : filtrados;
  if (visibles.length === 0) {
    body.innerHTML = filaVacia(6, "Ningún socio con esa búsqueda.");
    return;
  }
  body.innerHTML = visibles
    .map(
      (s) => `
    <tr class="fila-clickeable" data-id="${s.id}">
      <td data-label="N°" class="mono">${esc(s.numero)}</td>
      <td data-label="Socio" class="m-titulo">
        <span class="celda-principal">${esc(s.nombre)}</span>
        ${s.documento ? `<span class="celda-meta">DNI ${esc(s.documento)}</span>` : ""}
        ${
          s.parece_que_dejo
            ? `<span class="celda-meta ledger-warn">${esc(textoDejo(s))}</span>`
            : s.situacion !== "baja" && textoSinVenir(s)
              ? `<span class="celda-meta ledger-warn">${esc(textoSinVenir(s))}</span>`
              : ""
        }
      </td>
      ${celdaMovil(["N°", s.numero], nombresDePlanes(s), textoCuota(s))}
      <td data-label="Planes">${esc(nombresDePlanes(s) || "—")}<span class="celda-meta">${esc(duracionesDePlanes(s))}</span></td>
      <td data-label="Estado" class="m-estado">${badgeSituacion(s)}</td>
      <td data-label="Cuota">${esc(textoCuota(s))}</td>
      <td data-label="Debe" class="align-right mono${s.deuda > 0 ? " m-valor" : ""}">${s.deuda > 0 ? money(s.deuda) : "—"}</td>
    </tr>`
    )
    .join("");
}

document.getElementById("sociosBody").addEventListener("click", (e) => {
  const fila = e.target.closest("tr[data-id]");
  if (fila) abrirFicha(Number(fila.dataset.id));
});
sociosBuscar.addEventListener("input", renderLista);
sociosFiltro.addEventListener("click", (e) => {
  const boton = e.target.closest(".segmento");
  if (!boton) return;
  filtro = boton.dataset.filtro;
  for (const b of sociosFiltro.querySelectorAll(".segmento")) b.setAttribute("aria-pressed", String(b === boton));
  renderLista();
});

/* ---------- Alta (#/socios/nuevo) ---------- */

const formAlta = document.getElementById("formSocioAlta");
const altaQuien = document.getElementById("socioAltaQuien");
const altaPlanes = document.getElementById("socioAltaPlanes");
const altaCotizacion = document.getElementById("socioAltaCotizacion");
const altaDescuento = document.getElementById("socioAltaDescuento");
let quien = "nuevo";
let cotizacionAlta = 0;
// La consulta de la que sale el alta (hist. §90): sus datos vienen cargados y,
// al darlo de alta, el servidor la gana. Se toma al abrir el alta y se suelta
// al guardar.
let consultaPendiente = null;
let consultaDelAlta = null;

const etiquetaCliente = (c) => (c.documento ? `${c.nombre} — DNI ${c.documento}` : c.nombre);

function pintarQuien() {
  for (const b of altaQuien.querySelectorAll(".segmento")) b.setAttribute("aria-pressed", String(b.dataset.quien === quien));
  document.getElementById("socioAltaNuevo").hidden = quien !== "nuevo";
  document.getElementById("socioAltaCliente").hidden = quien !== "cliente";
}

altaQuien.addEventListener("click", (e) => {
  const boton = e.target.closest(".segmento");
  if (!boton) return;
  quien = boton.dataset.quien;
  limpiarErrores(formAlta);
  pintarQuien();
  (quien === "nuevo" ? formAlta.nombre : formAlta.cliente).focus();
});

function textoDesde(plan) {
  const opciones = opcionesActivas(plan);
  if (opciones.length === 1) return `${opciones[0].duracion}, ${money(opciones[0].precio)}`;
  return `${opciones.length} duraciones, desde ${money(Math.min(...opciones.map((o) => o.precio)))}`;
}

// Cada plan es una tarjeta con su casilla; al marcarla aparecen sus duraciones
// para elegir una (la más corta, de entrada).
function pintarPlanesAlta() {
  const ofrecidos = planesOfrecidos();
  if (ofrecidos.length === 0) {
    altaPlanes.innerHTML = esAdmin()
      ? `<p class="opciones-cargando">Todavía no hay planes. <a class="btn-link" href="#/planes-socio">Creá el primero</a> y volvé.</p>`
      : `<p class="opciones-cargando">Todavía no hay planes: pedile a un administrador que los cargue en Socios → Planes.</p>`;
    return;
  }
  altaPlanes.innerHTML = ofrecidos
    .map((p) => {
      const chips = opcionesActivas(p)
        .map(
          (o, i) => `
        <label class="duracion-chip">
          <input type="radio" name="opcion-${p.id}" value="${o.id}"${i === 0 ? " checked" : ""} />
          <span class="duracion-chip-nombre">${esc(o.duracion)}</span>
          <span class="duracion-chip-precio mono">${money(o.precio)}</span>
        </label>`
        )
        .join("");
      return `
      <div class="plan-elegir">
        <label class="plan-elegir-cabeza">
          <input type="checkbox" name="plan" value="${p.id}"${ofrecidos.length === 1 ? " checked" : ""} />
          <span class="plan-elegir-icono">${icono("calendar-clock")}</span>
          <span class="plan-elegir-texto">
            <span class="plan-elegir-nombre">${esc(p.nombre)}</span>
            <span class="plan-elegir-desde">${esc(textoDesde(p))}</span>
          </span>
          <span class="opcion-tarjeta-check">${icono("check")}</span>
        </label>
        <div class="plan-elegir-duraciones" role="radiogroup" aria-label="Duración de ${esc(p.nombre)}">${chips}</div>
      </div>`;
    })
    .join("");
}

function planesElegidos() {
  return [...altaPlanes.querySelectorAll('input[name="plan"]:checked')]
    .map((casilla) => {
      const plan = planes.find((p) => p.id === Number(casilla.value));
      const opcionId = Number(altaPlanes.querySelector(`input[name="opcion-${plan.id}"]:checked`)?.value);
      return { plan, opcion: plan.opciones.find((o) => o.id === opcionId) };
    })
    .filter((elegido) => elegido.opcion);
}

// Lo que va a pasar, dicho antes de apretar: qué día vence cada cuota, qué
// período se cobra primero y cuánto, con los descuentos que le tocan.
async function pintarResumenAlta() {
  const elegidos = planesElegidos();
  const alta = formAlta.fecha_alta.value;
  const nota = document.getElementById("socioAltaVencimiento");
  const resumen = document.getElementById("socioAltaResumen");
  const pedido = ++cotizacionAlta;
  if (elegidos.length === 0 || !alta) {
    nota.textContent = "";
    altaCotizacion.hidden = true;
    resumen.textContent = elegidos.length ? "Elegí desde cuándo es socio." : "Elegí al menos un plan para ver la primera cuota.";
    return;
  }
  const dia = Number(alta.slice(8));
  const finDeMes = dia > 28 ? " (o el último día del mes, si no lo tiene)" : "";
  const cada = elegidos.every((e) => e.opcion.meses === 1) ? "mes" : "período";
  nota.textContent = `${elegidos.length > 1 ? "Las cuotas vencen" : "La cuota vence"} el día ${dia}${finDeMes} de cada ${cada}.`;
  let cotizacion;
  try {
    cotizacion = await api("/api/socios/cotizacion", {
      method: "POST",
      body: { planes: elegidos.map((e) => ({ opcion_id: e.opcion.id })), descuento_id: valorDescuento(altaDescuento) },
      error: "No se pudo calcular la primera cuota."
    });
  } catch {
    return;
  }
  if (pedido !== cotizacionAlta) return;
  altaCotizacion.innerHTML = lineasCotizacion(cotizacion, alta);
  altaCotizacion.hidden = false;
  const hoy = hoyISO();
  const yaVenia = alta < hoy && elegidos.some((e) => primerPeriodo(alta, e.opcion.meses, hoy)?.desde !== alta);
  resumen.textContent =
    `${elegidos.length > 1 ? "Primer pago" : "Primera cuota"}: ${money(cotizacion.total)}.` +
    (yaVenia ? " Ya venía: se cobra el período que corre, no los anteriores." : "");
}

altaPlanes.addEventListener("change", () => {
  limpiarError(altaPlanes);
  pintarResumenAlta();
});
// La última vez que vino es de alguien que ya venía: con alta hacia atrás.
function pintarUltimaVez() {
  const yaVenia = Boolean(formAlta.fecha_alta.value) && formAlta.fecha_alta.value < hoyISO();
  document.getElementById("socioAltaUltimaVezCampo").hidden = !yaVenia;
  document.getElementById("socioAltaUltimaVezAyuda").hidden = !yaVenia;
  formAlta.ultima_vez.min = formAlta.fecha_alta.value;
  formAlta.ultima_vez.max = hoyISO();
  if (!yaVenia) formAlta.ultima_vez.value = "";
}

formAlta.fecha_alta.addEventListener("change", () => {
  pintarUltimaVez();
  pintarResumenAlta();
});
altaDescuento.addEventListener("change", pintarResumenAlta);

async function abrirAlta() {
  document.getElementById("sociosLista").hidden = true;
  document.getElementById("socioAlta").hidden = false;
  formAlta.reset();
  limpiarErrores(formAlta);
  quien = "nuevo";
  pintarQuien();
  formAlta.fecha_alta.value = hoyISO();
  pintarUltimaVez();
  altaPlanes.innerHTML = `<p class="opciones-cargando">Cargando planes…</p>`;
  altaCotizacion.hidden = true;
  const [, , , clientes] = await Promise.all([
    cargarPlanes(),
    cargarDescuentos(),
    cargarSocios(),
    api("/api/clientes", { error: "No se pudieron cargar los clientes." })
  ]);
  // Después del primer await: el router pone el título de la vista ("Socios")
  // recién después de llamar a este handler.
  document.getElementById("vistaTitulo").textContent = "Nuevo socio";
  document.title = "Nuevo socio · Nexo";
  // Los que ya son socios no se ofrecen, ni el cliente genérico del mostrador.
  const yaSocios = new Set(socios.map((s) => s.cliente_id));
  clientesLibres = clientes.filter((c) => !yaSocios.has(c.id) && c.nombre !== "Consumidor final");
  document.getElementById("socioAltaClientes").innerHTML = clientesLibres
    .map((c) => `<option value="${esc(etiquetaCliente(c))}"></option>`)
    .join("");
  const manuales = descuentos.filter((d) => d.activo && d.aplica === "manual");
  document.getElementById("socioAltaDescuentoCampo").hidden = manuales.length === 0;
  altaDescuento.innerHTML = opcionesDescuento(manuales);
  pintarPlanesAlta();
  pintarResumenAlta();
  consultaDelAlta = consultaPendiente;
  consultaPendiente = null;
  if (consultaDelAlta) {
    const cliente = clientesLibres.find((c) => c.id === consultaDelAlta.cliente_id);
    if (cliente) {
      quien = "cliente";
      pintarQuien();
      formAlta.cliente.value = etiquetaCliente(cliente);
    } else {
      formAlta.nombre.value = consultaDelAlta.nombre ?? "";
      formAlta.telefono.value = consultaDelAlta.telefono ?? "";
      formAlta.email.value = consultaDelAlta.email ?? "";
    }
    return;
  }
  if (conMouse()) formAlta.nombre.focus();
}

formAlta.addEventListener("submit", async (e) => {
  e.preventDefault();
  limpiarErrores(formAlta);
  const elegidos = planesElegidos();
  const cuerpo = {
    planes: elegidos.map((elegido) => ({ opcion_id: elegido.opcion.id })),
    fecha_alta: formAlta.fecha_alta.value,
    descuento_id: valorDescuento(altaDescuento),
    ultima_vez: formAlta.ultima_vez.value || null
  };
  if (consultaDelAlta) cuerpo.crm_oportunidad_id = consultaDelAlta.crm_oportunidad_id;
  if (quien === "nuevo") {
    const nombre = formAlta.nombre.value.trim();
    if (!nombre) {
      marcarError(formAlta.nombre, "Escribí el nombre y apellido del socio.");
      formAlta.nombre.focus();
      return;
    }
    cuerpo.cliente = {
      nombre,
      documento: formAlta.documento.value.trim(),
      telefono: formAlta.telefono.value.trim(),
      email: formAlta.email.value.trim()
    };
  } else {
    const cliente = clientesLibres.find((c) => etiquetaCliente(c) === formAlta.cliente.value.trim());
    if (!cliente) {
      marcarError(formAlta.cliente, "Elegí el cliente de la lista que aparece al escribir.");
      formAlta.cliente.focus();
      return;
    }
    cuerpo.cliente_id = cliente.id;
  }
  if (elegidos.length === 0) {
    marcarError(altaPlanes, "Elegí al menos un plan.");
    altaPlanes.querySelector("input")?.focus();
    return;
  }
  if (!cuerpo.fecha_alta) {
    marcarError(formAlta.fecha_alta, "Elegí desde cuándo es socio.");
    formAlta.fecha_alta.focus();
    return;
  }

  const boton = formAlta.querySelector('button[type="submit"]');
  const socio = await enviando(boton, () =>
    api("/api/socios", { method: "POST", body: cuerpo, error: "No se pudo dar de alta al socio." })
  );
  consultaDelAlta = null;
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  avisar(`Alta lista: N° ${socio.numero}, ${socio.nombre}.`, "ok");
  // La ficha no cambia el hash: sin esto, un F5 volvería a abrir el alta.
  history.replaceState(null, "", "#/socios");
  await mostrarFicha(socio);
});

/* ---------- Ficha del socio ---------- */

// Las cuotas de la ficha juntas por su cobro: los planes que empiezan el
// mismo día se cobran juntos (hist. §208), y un combo de precio fijo de antes
// de §208 (una venta por plan) también va en una fila (`cobro`, del servidor).
function cuotasPorCobro(cuotas) {
  const porCobro = new Map();
  for (const c of cuotas) {
    const clave = c.cobro ?? c.venta_id;
    if (!porCobro.has(clave)) porCobro.set(clave, []);
    porCobro.get(clave).push(c);
  }
  // Adentro del cobro, en el orden en que se generaron (la ficha va al revés).
  return [...porCobro.values()].map((grupo) => grupo.sort((a, b) => a.venta_id - b.venta_id || a.id - b.id));
}

// Un estado para la fila: el de sus cuotas si es el mismo; si no, lo que falta.
function estadoDelCobro(cuotas, saldo) {
  const [c] = cuotas;
  if (cuotas.every((x) => x.estado === c.estado)) return { ...c, saldo };
  if (saldo < 0.005) return { ...c, estado: "pagada", saldo: 0 };
  return { ...c, estado: cuotas.some((x) => x.cobrado > 0) ? "parcial" : "pendiente", saldo };
}

function detalleCuota(c) {
  if (!c.descuento_pct) return c.duracion;
  if (c.descuento_precio_combo != null) return `${c.duracion} · ${c.descuento}, ${money(c.descuento_precio_combo)} por mes`;
  return `${c.duracion} · −${porcentaje(c.descuento_pct)} ${c.descuento ?? ""}`;
}

function badgeCuota(c) {
  if (c.estado === "pagada") return badge("status-cobrado", "Pagada").html;
  if (c.estado === "bonificada") return badge("", "Bonificada").html;
  if (c.estado === "sin_cargo") return badge("", "Sin cargo").html;
  if (c.estado === "parcial") return badge("status-pendiente", `Falta ${money(c.saldo)}`).html;
  return c.desde === hoyISO() ? badge("status-pendiente", "Vence hoy").html : badge("status-vencido", "Vencida").html;
}

// Un botón por medio de cobro (hist. §215): Efectivo, Débito, Transferencia…
// los que el negocio tiene activos. El efectivo va primero y resaltado, que es
// lo más común en una recepción.
const botonesCobro = () => botonesDeMedios(medios, "data-cobrar", { chicos: false });

function pintarCobroFicha(s) {
  const panel = document.getElementById("fichaSocioCobro");
  panel.hidden = s.deuda <= 0;
  if (s.deuda <= 0) return;
  document.getElementById("fichaSocioCobroTitulo").textContent = `Debe ${money(s.deuda)}`;
  const otras = s.saldo_cuenta - s.deuda;
  document.getElementById("fichaSocioCobroNota").textContent =
    `${plural(s.cuotas_impagas, "cuota sin pagar", "cuotas sin pagar")}, desde el ${fechaAR(s.debe_desde)}.` +
    (otras > 0.005 ? ` Además debe ${money(otras)} de otras compras, que se cobran desde Cuentas corrientes.` : "");
  document.getElementById("fichaSocioCobroCuentas").innerHTML = botonesCobro();
}

// Qué pasa con un plan: cuándo es su próxima cuota, cuándo empieza o desde
// cuándo lo dejó.
function estadoDelPlan(p) {
  const hoy = hoyISO();
  if (p.estado === "baja") return `${p.duracion} · lo dejó el ${fechaAR(p.fecha_baja)}`;
  if (!(p.cubierto_hasta >= hoy) && p.ciclo_desde > hoy) return `${p.duracion} · empieza el ${fechaAR(p.ciclo_desde)}`;
  if (p.cubierto_hasta) return `${p.duracion} · próxima cuota el ${fechaAR(sumarDias(p.cubierto_hasta, 1))}`;
  return p.duracion;
}

// Las duraciones a las que puede pasar: las que se ofrecen, y la suya aunque
// ya no se ofrezca.
function selectDuracion(p) {
  const plan = planes.find((x) => x.id === p.plan_id);
  const opciones = (plan?.opciones ?? []).filter((o) => o.activo || o.id === p.opcion_id);
  const lista = opciones.length ? opciones : [{ id: p.opcion_id, duracion: p.duracion, precio: p.precio_lista, activo: false }];
  const items = lista.map(
    (o) => `<option value="${o.id}"${o.id === p.opcion_id ? " selected" : ""}>${esc(o.duracion)}, ${money(o.precio)}${o.activo ? "" : " (ya no se ofrece)"}</option>`
  );
  return `
    <label class="visualmente-oculto" for="socioDuracion${p.id}">Duración de ${esc(p.plan)}</label>
    <select class="select-inline" id="socioDuracion${p.id}" data-duracion="${p.id}">${items.join("")}</select>`;
}

function pintarPlanesFicha(s) {
  const lista = document.getElementById("fichaSocioPlanes");
  if (s.planes.length === 0) {
    lista.innerHTML = `<li class="socio-planes-vacio">Todavía no tiene planes.</li>`;
    return;
  }
  lista.innerHTML = s.planes
    .map((p) => {
      const activo = p.estado === "activa";
      const precio = activo
        ? precioConDescuento(p.precio_lista, p.precio, p.descuento)
        : `<span class="cotizacion-precio"><span class="mono">${money(p.precio_lista)}</span></span>`;
      const acciones = activo
        ? `${selectDuracion(p)}<button type="button" class="btn-link" data-dejar="${p.id}">Dejar</button>`
        : `<button type="button" class="btn-link" data-reactivar="${p.id}">Reactivar</button>`;
      return `
    <li class="socio-plan${activo ? "" : " is-baja"}">
      <div class="socio-plan-texto">
        <p class="socio-plan-nombre">${esc(p.plan)}</p>
        <p class="socio-plan-meta">${esc(estadoDelPlan(p))}</p>
      </div>
      ${precio}
      <div class="socio-plan-acciones">${acciones}</div>
    </li>`;
    })
    .join("");
}

const formDescuentoSocio = document.getElementById("formSocioDescuento");
const fichaDescuento = document.getElementById("fichaSocioDescuento");

// Se ve si hay descuentos a mano para elegir, o si ya tiene uno.
function pintarDescuentoFicha(s) {
  const lista = descuentos.filter((d) => d.aplica === "manual" && (d.activo || d.id === s.descuento_id));
  formDescuentoSocio.hidden = lista.length === 0;
  fichaDescuento.innerHTML = opcionesDescuento(lista);
  fichaDescuento.value = s.descuento_id ? String(s.descuento_id) : "";
  formDescuentoSocio.querySelector('button[type="submit"]').disabled = true;
}

function pintarFicha(s) {
  fichaSocio = s;
  document.getElementById("fichaSocioNombre").textContent = s.nombre;
  const datos = [
    ["N° de socio", String(s.numero)],
    ["Estado", badge(SITUACION[s.situacion].clase, SITUACION[s.situacion].texto)],
    ["Socio desde", fechaAR(s.fecha_alta)],
    ["DNI", s.documento],
    ["Teléfono", s.telefono],
    ["Descuento a mano", s.descuento ? `${s.descuento} (${porcentaje(s.descuento_porcentaje)})` : "Ninguno"]
  ];
  if (moduloActivo("ingreso")) datos.push(["Último ingreso", s.ultimo_ingreso ? fechaHoraAR(s.ultimo_ingreso) : "Todavía no vino"]);
  if (s.situacion === "baja" && s.fecha_baja) datos.push(["De baja desde", fechaAR(s.fecha_baja)]);
  document.getElementById("fichaSocioDatos").innerHTML = camposFicha(datos);
  document.getElementById("fichaSocioDaClases").checked = Boolean(s.da_clases);

  document.getElementById("btnSocioEstado").innerHTML =
    s.situacion === "baja" ? `${icono("undo-2")} Reactivar` : `${icono("log-out")} Dar de baja`;
  pintarDejo(s);

  let alDia = "—";
  if (s.situacion === "por_empezar") alDia = `Empieza el ${fechaAR(s.empieza)}`;
  else if (s.al_dia_hasta) alDia = fechaAR(s.al_dia_hasta);
  else if (s.sin_cuota_del_mes) alDia = "Sin cuota este mes";
  document.getElementById("fichaSocioAlDia").textContent = alDia;
  document.getElementById("fichaSocioDeuda").textContent = money(s.deuda);
  const haceUnMes = sumarDias(hoyISO(), -30);
  document.getElementById("fichaSocioIngresos").textContent = s.ingresos.filter((i) => i.fecha.slice(0, 10) >= haceUnMes).length;

  pintarCobroFicha(s);
  pintarPlanesFicha(s);
  pintarDescuentoFicha(s);
  cerrarSumar();

  const sinCuotas = s.situacion === "por_empezar" ? `La primera cuota se genera el ${fechaAR(s.empieza)}.` : "Todavía no tiene cuotas.";
  const cobros = cuotasPorCobro(s.cuotas);
  document.getElementById("fichaSocioCuotas").innerHTML =
    cobros.length === 0
      ? filaVacia(5, sinCuotas)
      : cobros
          .map((cuotas) => {
            const [c] = cuotas;
            const hasta = cuotas.map((x) => x.hasta).sort().at(-1);
            // El combo de precio fijo es el mismo en sus planes: se dice una vez.
            const detalle = [...new Set(cuotas.map(detalleCuota))].join(" · ");
            const importe = cuotas.reduce((acc, x) => acc + x.importe, 0);
            const saldo = cuotas.reduce((acc, x) => acc + x.saldo, 0);
            const ventas = [...new Set(cuotas.map((x) => x.venta_id))];
            return `
    <tr>
      <td data-label="Período" class="m-titulo">${esc(fechaAR(c.desde))} al ${esc(fechaAR(hasta))}</td>
      <td data-label="Plan">${esc(cuotas.map((x) => x.plan).join(" + "))}<span class="celda-meta">${esc(detalle)}</span></td>
      <td data-label="Importe" class="align-right mono m-valor">${money(importe)}</td>
      <td data-label="Estado" class="m-estado">${badgeCuota(estadoDelCobro(cuotas, saldo))}</td>
      ${celdaMovil(cuotas.map((x) => x.plan).join(" + "))}
      <td data-label="Venta" class="m-accion">${ventas.map((v) => `<button type="button" class="btn-link" data-venta="${v}">#${v}</button>`).join(" ")}</td>
    </tr>`;
          })
          .join("");

  document.getElementById("fichaSocioIngresosBody").innerHTML =
    s.ingresos.length === 0
      ? filaVacia(3, "Todavía no registró ningún ingreso.")
      : s.ingresos
          .map(
            (i) => `
    <tr>
      <td data-label="Cuándo" class="m-titulo">${esc(fechaHoraAR(i.fecha))}</td>
      <td data-label="Cómo estaba" class="m-estado">${i.al_dia ? badge("status-cobrado", "Al día").html : badge("status-vencido", `Debía ${money(i.deuda)}`).html}</td>
      <td data-label="Lo atendió">${esc(i.usuario)}</td>
      ${celdaMovil(i.usuario)}
    </tr>`
          )
          .join("");

  // Su cinturón en cada actividad (hist. §230, dominios/grados.js).
  invocar("pintar:gradosDelSocio", s);

  // Las clases a las que vino, por actividad (hist. §226): la base de los
  // grados. Sin ninguna, el panel no aparece.
  const clases = s.clases ?? { total: 0, por_actividad: [], ultimas: [] };
  document.getElementById("fichaSocioClasesPanel").hidden = clases.total === 0;
  document.getElementById("fichaSocioClasesTitulo").textContent = `Clases (${clases.total})`;
  document.getElementById("fichaSocioClasesActividades").innerHTML = clases.por_actividad
    .map(
      (a) => `
      <li class="color-${esc(a.color)}">
        <strong>${esc(a.nombre)}</strong>
        <span>${esc(a.cantidad)} ${a.cantidad === 1 ? "clase" : "clases"} · la última el ${esc(fechaAR(a.ultima))}</span>
      </li>`
    )
    .join("");
  document.getElementById("fichaSocioClasesUltimas").textContent = clases.ultimas.length
    ? `Últimas: ${clases.ultimas.map((u) => `${u.actividad} el ${fechaAR(u.fecha)}`).join(" · ")}`
    : "";
}

async function cobrar(socio, medioId, boton) {
  const medio = medios.find((m) => m.id === medioId);
  if (!medio) return null;
  const como = await confirmarCobroConMedio({
    medio,
    cuentas,
    importe: socio.deuda,
    quien: socio.nombre,
    que: `salda ${plural(socio.cuotas_impagas, "cuota", "cuotas")}`
  });
  if (!como) return null;
  const resultado = await enviando(boton, () =>
    api(`/api/socios/${socio.id}/cobros`, {
      method: "POST",
      body: como,
      error: "No se pudo registrar el cobro."
    })
  );
  avisar(`Cobrado ${money(resultado.cobrado)} con ${resultado.en}.`, "ok");
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  return resultado;
}

document.getElementById("fichaSocioCobroCuentas").addEventListener("click", async (e) => {
  const boton = e.target.closest("[data-cobrar]");
  if (!boton || !fichaSocio) return;
  const resultado = await cobrar(fichaSocio, Number(boton.dataset.medio), boton);
  if (resultado) pintarFicha(resultado.socio);
});

// Un cambio en un plan del socio (duración, dejar, reactivar).
async function cambiarPlanDelSocio(inscripcionId, cuerpo, aviso, control) {
  const socio = await enviando(control, () =>
    api(`/api/socios/${fichaSocio.id}/planes/${inscripcionId}`, { method: "PATCH", body: cuerpo, error: "No se pudo cambiar el plan." })
  );
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  pintarFicha(socio);
  avisar(aviso, "ok");
}

const fichaPlanes = document.getElementById("fichaSocioPlanes");

fichaPlanes.addEventListener("change", async (e) => {
  const select = e.target.closest("[data-duracion]");
  if (!select || !fichaSocio) return;
  const plan = fichaSocio.planes.find((p) => p.id === Number(select.dataset.duracion));
  if (Number(select.value) === plan.opcion_id) return;
  const opcion = planes.find((x) => x.id === plan.plan_id)?.opciones.find((o) => o.id === Number(select.value));
  const ok = await confirmar({
    titulo: "Cambiar duración",
    cuerpo: `¿Pasar ${plan.plan} a ${opcion.duracion.toLowerCase()} (${money(opcion.precio)}, antes de descuentos) desde la próxima cuota? La de ahora no cambia.`,
    aceptar: "Cambiar"
  });
  if (!ok) {
    select.value = String(plan.opcion_id);
    return;
  }
  await cambiarPlanDelSocio(plan.id, { opcion_id: opcion.id }, `${plan.plan} pasa a ${opcion.duracion.toLowerCase()} desde la próxima cuota.`, select);
});

fichaPlanes.addEventListener("click", async (e) => {
  const boton = e.target.closest("[data-dejar], [data-reactivar]");
  if (!boton || !fichaSocio) return;
  const id = Number(boton.dataset.dejar ?? boton.dataset.reactivar);
  const plan = fichaSocio.planes.find((p) => p.id === id);
  const deja = boton.dataset.dejar !== undefined;
  const ultimo = deja && planesActivos(fichaSocio).length === 1;
  const ok = await confirmar(
    deja
      ? {
          titulo: `Dejar ${plan.plan}`,
          cuerpo:
            `${plan.plan} deja de generar cuotas. Lo que ya debe sigue en su cuenta corriente.` +
            (ultimo ? ` Es su único plan: ${fichaSocio.nombre} queda de baja.` : ""),
          aceptar: "Dejar",
          destructivo: true
        }
      : {
          titulo: `Reactivar ${plan.plan}`,
          cuerpo: "Vuelve a generar cuotas desde hoy, o desde que termine el período que ya tenía pagado. Los meses de baja no se cobran.",
          aceptar: "Reactivar"
        }
  );
  if (!ok) return;
  await cambiarPlanDelSocio(id, { estado: deja ? "baja" : "activa" }, deja ? `Dejó ${plan.plan}.` : `Volvió a ${plan.plan}.`, boton);
});

/* Sumar un plan desde la ficha */

const formSumar = document.getElementById("formSocioSumarPlan");
const botonSumar = document.getElementById("btnSocioSumarPlan");
const sumarPlan = document.getElementById("socioSumarPlan");
const sumarDuracion = document.getElementById("socioSumarDuracion");
const sumarCotizacion = document.getElementById("socioSumarCotizacion");
let cotizacionSumar = 0;

function cerrarSumar() {
  formSumar.hidden = true;
  botonSumar.hidden = false;
  sumarCotizacion.hidden = true;
}

function pintarDuracionesSumar() {
  const plan = planes.find((p) => p.id === Number(sumarPlan.value));
  sumarDuracion.innerHTML = opcionesActivas(plan)
    .map((o) => `<option value="${o.id}">${esc(o.duracion)}, ${money(o.precio)}</option>`)
    .join("");
}

async function cotizarSumar() {
  const pedido = ++cotizacionSumar;
  let cotizacion;
  try {
    cotizacion = await api("/api/socios/cotizacion", {
      method: "POST",
      body: { planes: [{ opcion_id: Number(sumarDuracion.value) }], socio_id: fichaSocio.id },
      error: "No se pudo calcular la primera cuota."
    });
  } catch {
    return;
  }
  if (pedido !== cotizacionSumar) return;
  sumarCotizacion.innerHTML = lineasCotizacion(cotizacion, formSumar.fecha_alta.value || hoyISO());
  sumarCotizacion.hidden = false;
}

botonSumar.addEventListener("click", () => {
  if (!fichaSocio) return;
  const ya = new Set(planesActivos(fichaSocio).map((p) => p.plan_id));
  const disponibles = planesOfrecidos().filter((p) => !ya.has(p.id));
  if (disponibles.length === 0) {
    avisar(
      planesOfrecidos().length ? "Ya tiene todos los planes que se ofrecen." : "Todavía no hay planes: crealos en Socios → Planes.",
      "atencion"
    );
    return;
  }
  sumarPlan.innerHTML = disponibles.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join("");
  pintarDuracionesSumar();
  formSumar.fecha_alta.value = hoyISO();
  formSumar.hidden = false;
  botonSumar.hidden = true;
  sumarPlan.focus();
  cotizarSumar();
});

sumarPlan.addEventListener("change", () => {
  pintarDuracionesSumar();
  cotizarSumar();
});
sumarDuracion.addEventListener("change", cotizarSumar);
formSumar.fecha_alta.addEventListener("change", cotizarSumar);
document.getElementById("btnSocioSumarCancelar").addEventListener("click", () => {
  cerrarSumar();
  botonSumar.focus();
});

formSumar.addEventListener("submit", async (e) => {
  e.preventDefault();
  const plan = planes.find((p) => p.id === Number(sumarPlan.value));
  const socio = await enviando(formSumar.querySelector('button[type="submit"]'), () =>
    api(`/api/socios/${fichaSocio.id}/planes`, {
      method: "POST",
      body: { opcion_id: Number(sumarDuracion.value), fecha_alta: formSumar.fecha_alta.value },
      error: "No se pudo sumar el plan."
    })
  );
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  pintarFicha(socio);
  avisar(`Sumó ${plan.nombre}.`, "ok");
});

/* Si da clases (hist. §228) */

const fichaDaClases = document.getElementById("fichaSocioDaClases");
fichaDaClases.addEventListener("change", async () => {
  const daClases = fichaDaClases.checked;
  fichaDaClases.disabled = true;
  let socio;
  try {
    socio = await api(`/api/socios/${fichaSocio.id}/da-clases`, {
      method: "PUT",
      body: { da_clases: daClases },
      error: "No se pudo guardar si da clases."
    });
  } catch {
    fichaDaClases.checked = !daClases;
    return;
  } finally {
    fichaDaClases.disabled = false;
  }
  pintarFicha(socio);
  avisar(daClases ? `${socio.nombre} da clases: en la entrada va a ver «La doy».` : `${socio.nombre} ya no da clases.`, "ok");
});

/* Descuento a mano y baja del socio entero */

fichaDescuento.addEventListener("change", () => {
  formDescuentoSocio.querySelector('button[type="submit"]').disabled = valorDescuento(fichaDescuento) === (fichaSocio?.descuento_id ?? null);
});

formDescuentoSocio.addEventListener("submit", async (e) => {
  e.preventDefault();
  const socio = await enviando(formDescuentoSocio.querySelector('button[type="submit"]'), () =>
    api(`/api/socios/${fichaSocio.id}`, {
      method: "PATCH",
      body: { descuento_id: valorDescuento(fichaDescuento) },
      error: "No se pudo cambiar el descuento."
    })
  );
  await refrescar([cargarSocios()]);
  pintarFicha(socio);
  avisar(socio.descuento ? `Desde la próxima cuota tiene "${socio.descuento}".` : "Ya no tiene descuento a mano.", "ok");
});

// El aviso de "Parece que dejó" en la ficha: darlo de baja borrando la cuota
// de los meses que no vino (solo el admin) o dejándola como deuda.
function pintarDejo(s) {
  const aviso = document.getElementById("fichaSocioDejo");
  const d = s.parece_que_dejo;
  aviso.hidden = !d;
  if (!d) return;
  const periodos = new Set(d.cuotas.map((c) => c.desde)).size;
  const meses = periodos === 1 ? `la cuota del ${fechaAR(d.cuotas[0].desde)}` : `${periodos} cuotas`;
  const cuando = d.vino ? `No viene desde el ${fechaAR(d.desde)}` : "Nunca vino";
  aviso.innerHTML = `
    <p><strong>Parece que dejó de venir.</strong> ${esc(cuando)} y debe ${esc(meses)} (${money(d.total)}), de meses que no vino.</p>
    <div class="socio-dejo-botones">
      ${esAdmin() ? `<button type="button" class="btn btn-primary btn-chico" data-dejo="borrar">Darlo de baja y borrar esa deuda</button>` : ""}
      <button type="button" class="btn btn-secundario btn-chico" data-dejo="dejar">Darlo de baja y dejar la deuda</button>
    </div>
    <p class="campo-ayuda">Si vuelve, se lo reactiva acá mismo y paga desde ese día. Si sigue viniendo, este aviso se va solo.</p>`;
}

document.getElementById("fichaSocioDejo").addEventListener("click", async (e) => {
  const boton = e.target.closest("[data-dejo]");
  const s = fichaSocio;
  if (!boton || !s) return;
  const borrar = boton.dataset.dejo === "borrar";
  const ok = await confirmar({
    titulo: "Dar de baja",
    cuerpo: borrar
      ? `${s.nombre} queda de baja y la deuda de los meses que no vino (${money(s.parece_que_dejo.total)}) se borra: esas cuotas quedan bonificadas.`
      : `${s.nombre} queda de baja. La deuda (${money(s.deuda)}) sigue en su cuenta corriente.`,
    aceptar: "Dar de baja",
    destructivo: true
  });
  if (!ok) return;
  const socio = await enviando(boton, () =>
    api(`/api/socios/${s.id}`, {
      method: "PATCH",
      body: { estado: "baja", ...(borrar ? { bonificar_sin_venir: true } : {}) },
      error: "No se pudo dar de baja."
    })
  );
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  pintarFicha(socio);
  avisar(borrar ? `${socio.nombre} quedó de baja, sin la deuda de los meses que no vino.` : `${socio.nombre} quedó de baja.`, "ok");
});

document.getElementById("btnSocioEstado").addEventListener("click", async (e) => {
  const s = fichaSocio;
  if (!s) return;
  const boton = e.currentTarget;
  const darDeBaja = s.situacion !== "baja";
  const ok = await confirmar(
    darDeBaja
      ? {
          titulo: "Dar de baja",
          cuerpo:
            `${s.nombre} deja todos sus planes: no genera más cuotas y no va a poder entrar.` +
            (s.deuda > 0 ? ` Lo que debe (${money(s.deuda)}) sigue en su cuenta corriente.` : ""),
          aceptar: "Dar de baja",
          destructivo: true
        }
      : {
          titulo: "Reactivar",
          cuerpo: `${s.nombre} vuelve con los planes que tenía, desde hoy o desde que termine lo que ya tenía pagado. Los meses de baja no se cobran.`,
          aceptar: "Reactivar"
        }
  );
  if (!ok) return;
  const socio = await enviando(boton, () =>
    api(`/api/socios/${s.id}`, {
      method: "PATCH",
      body: { estado: darDeBaja ? "baja" : "activo" },
      error: darDeBaja ? "No se pudo dar de baja." : "No se pudo reactivar."
    })
  );
  await refrescar([cargarSocios(), recargarOtrasVistas()]);
  pintarFicha(socio);
  avisar(darDeBaja ? `${socio.nombre} quedó de baja.` : `${socio.nombre} volvió a estar activo.`, "ok");
});

document.getElementById("btnSocioContacto").addEventListener("click", () => {
  if (fichaSocio) invocar("abrirFicha:cliente", fichaSocio.cliente_id);
});
document.getElementById("fichaSocioCuotas").addEventListener("click", (e) => {
  const boton = e.target.closest("[data-venta]");
  if (boton) invocar("abrirFicha:venta", Number(boton.dataset.venta));
});
document.getElementById("btnVolverSocios").addEventListener("click", () => mostrarVista("socios"));

// Planes y descuentos se traen cada vez: pudieron cambiar en su pantalla.
async function mostrarFicha(socio) {
  await Promise.all([cargarPlanes(), cargarDescuentos(), cuentas.length ? null : cargarCuentas()]);
  pintarFicha(socio);
  mostrarVista("socio-detalle", { titulo: socio.nombre });
  window.scrollTo(0, 0);
}

async function abrirFicha(id) {
  await mostrarFicha(await api(`/api/socios/${id}`, { error: "No se pudo cargar el socio." }));
}
// Desde la lista de cuotas (dominios/cuotas.js, hist. §208).
registrar("abrirFicha:socio", abrirFicha);

/* ---------- Ingreso (#/ingreso) ---------- */

const ingresoBuscar = document.getElementById("ingresoBuscar");
const ingresoResultados = document.getElementById("ingresoResultados");
const ingresoTarjeta = document.getElementById("ingresoTarjeta");
const ingresoInicio = document.getElementById("ingresoInicio");
const ICONO_TONO = { ok: "circle-check", debe: "circle-alert", aviso: "info", baja: "lock" };
let resultados = [];
let marcado = -1;
let tarjetaSocio = null;

function enfocarBusqueda() {
  if (conMouse()) requestAnimationFrame(() => ingresoBuscar.focus());
}

function cerrarResultados() {
  ingresoResultados.hidden = true;
  ingresoBuscar.setAttribute("aria-expanded", "false");
  ingresoBuscar.removeAttribute("aria-activedescendant");
  resultados = [];
  marcado = -1;
}

function marcar(indice) {
  marcado = indice;
  ingresoResultados.querySelectorAll(".ingreso-opcion").forEach((li, i) => li.setAttribute("aria-selected", String(i === indice)));
  if (indice >= 0) {
    ingresoBuscar.setAttribute("aria-activedescendant", `ingresoOpcion${indice}`);
    document.getElementById(`ingresoOpcion${indice}`)?.scrollIntoView({ block: "nearest" });
  }
}

function pintarResultados() {
  const consulta = ingresoBuscar.value;
  if (!consulta.trim()) {
    cerrarResultados();
    return;
  }
  resultados = ordenarCoincidencias(socios.filter((s) => coincide(s, consulta)), consulta).slice(0, MAX_RESULTADOS);
  ingresoResultados.hidden = false;
  ingresoBuscar.setAttribute("aria-expanded", "true");
  ingresoResultados.innerHTML =
    resultados.length === 0
      ? `<li class="ingreso-sin-resultados">Nadie con ese nombre, DNI o número. ¿Es nuevo? <a class="btn-link" href="#/socios/nuevo">Darlo de alta</a></li>`
      : resultados
          .map(
            (s, i) => `
    <li class="ingreso-opcion" role="option" id="ingresoOpcion${i}" data-indice="${i}" aria-selected="false">
      <span class="ingreso-opcion-texto">
        <span class="ingreso-opcion-nombre">${esc(s.nombre)}</span>
        <span class="ingreso-opcion-meta">N° ${esc(s.numero)}${s.documento ? ` · DNI ${esc(s.documento)}` : ""} · ${esc(nombresDePlanes(s))}</span>
      </span>
      ${badgeSituacion(s)}
    </li>`
          )
          .join("");
  marcar(resultados.length ? 0 : -1);
}

ingresoBuscar.addEventListener("input", pintarResultados);
ingresoBuscar.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && resultados.length) {
    e.preventDefault();
    marcar((marcado + 1) % resultados.length);
  } else if (e.key === "ArrowUp" && resultados.length) {
    e.preventDefault();
    marcar((marcado - 1 + resultados.length) % resultados.length);
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (resultados[marcado]) elegir(resultados[marcado]);
  } else if (e.key === "Escape") {
    ingresoBuscar.value = "";
    cerrarResultados();
  }
});
// Que el click en un resultado no le saque el foco a la búsqueda antes de elegir.
ingresoResultados.addEventListener("mousedown", (e) => e.preventDefault());
ingresoResultados.addEventListener("click", (e) => {
  const opcion = e.target.closest(".ingreso-opcion");
  if (opcion) elegir(resultados[Number(opcion.dataset.indice)]);
});

// La tarjeta grande de la recepción. Sin `registrado` es la pregunta (debe,
// todavía no empezó o está de baja); con él, el ingreso ya quedó anotado.
function pintarTarjeta(s, registrado = null) {
  tarjetaSocio = s;
  ingresoInicio.hidden = true;
  ingresoTarjeta.hidden = false;
  let tono;
  let estado;
  let meta;
  let acciones = "";
  if (registrado) {
    ({ tono, estado, meta } = registrado);
    meta += ` Ingreso anotado a las ${registrado.hora}.`;
  } else if (s.situacion === "debe") {
    tono = "debe";
    estado = `Debe ${money(s.deuda)}`;
    meta = `${plural(s.cuotas_impagas, "cuota sin pagar", "cuotas sin pagar")}, desde el ${fechaAR(s.debe_desde)}.`;
    const cobros = botonesCobro();
    acciones = `${cobros}<button type="button" class="btn btn-secundario" data-accion="pasar">Dejar pasar igual</button>`;
  } else if (s.situacion === "por_empezar") {
    tono = "aviso";
    estado = "Todavía no empezó";
    meta = `Su plan empieza el ${fechaAR(s.empieza)}.`;
    acciones = `<button type="button" class="btn btn-secundario" data-accion="pasar">Dejar pasar igual</button>`;
  } else {
    tono = "baja";
    estado = "Está de baja";
    meta = `${s.fecha_baja ? `Desde el ${fechaAR(s.fecha_baja)}. ` : ""}Para que vuelva, reactivalo desde su ficha.`;
  }
  ingresoTarjeta.className = `ingreso-tarjeta ingreso-tarjeta-${tono}`;
  ingresoTarjeta.innerHTML = `
    <div class="ingreso-tarjeta-cuerpo">
      <span class="ingreso-tarjeta-icono">${icono(ICONO_TONO[tono])}</span>
      <div class="ingreso-tarjeta-texto">
        <p class="ingreso-tarjeta-estado">${esc(estado)}</p>
        <p class="ingreso-tarjeta-nombre">${esc(s.nombre)}</p>
        <p class="ingreso-tarjeta-meta">N° ${esc(s.numero)} · ${esc(nombresDePlanes(s))}. ${esc(meta)}</p>
      </div>
    </div>
    <div class="ingreso-tarjeta-acciones">
      ${acciones}
      <button type="button" class="btn-link" data-accion="ficha">Ver ficha</button>
    </div>`;
  // Lo que pide una decisión toma el foco; lo que ya pasó lo devuelve a la búsqueda.
  if (acciones) ingresoTarjeta.querySelector(".btn")?.focus();
  else enfocarBusqueda();
}

function pintarIngresosHoy() {
  document.getElementById("ingresosHoyCantidad").textContent = ingresosHoy.length ? plural(ingresosHoy.length, "ingreso", "ingresos") : "";
  document.getElementById("ingresosHoy").innerHTML =
    ingresosHoy.length === 0
      ? `<li class="ingreso-lista-vacia">Todavía no entró nadie hoy.</li>`
      : ingresosHoy
          .map(
            (i) => `
    <li class="ingreso-fila">
      <span class="ingreso-fila-hora mono">${esc(horaDe(i.fecha))}</span>
      <span class="ingreso-fila-texto">
        <button type="button" class="btn-link" data-socio="${i.socio_id}">${esc(i.nombre)}</button>
        <span class="ingreso-fila-meta">N° ${esc(i.numero)} · ${i.por_pantalla ? "entró solo, en la pantalla" : `lo atendió ${esc(i.usuario)}`}</span>
      </span>
      ${i.al_dia ? badge("status-cobrado", "Al día").html : badge("status-vencido", `Debía ${money(i.deuda)}`).html}
    </li>`
          )
          .join("");
}

async function registrarIngreso(socio, { tono, estado, detalle }) {
  // Si esperaba en la pantalla de entrada, ya lo atendieron.
  sacarAviso(socio.id);
  const ingreso = await api(`/api/socios/${socio.id}/ingresos`, {
    method: "POST",
    error: "No se pudo registrar el ingreso."
  });
  const s = ingreso.socio;
  if (ingreso.al_dia) {
    pintarTarjeta(s, { tono, estado, meta: detalle ?? (s.al_dia_hasta ? `Al día hasta el ${fechaAR(s.al_dia_hasta)}.` : "Al día."), hora: horaDe(ingreso.fecha) });
  } else {
    pintarTarjeta(s, { tono: "debe", estado: "Entró debiendo", meta: `Debe ${money(s.deuda)}.`, hora: horaDe(ingreso.fecha) });
  }
  pintarClasesIngreso(ingreso.clases ?? []);
  await refrescar([cargarIngresosHoy(), cargarSocios()]);
  pintarIngresosHoy();
}

// El ingreso por clase (hist. §228): las clases de ahora, para tocar a cuál
// va. Cada toque lo anota o lo saca de esa clase de hoy; no se anota solo,
// porque también se entra a una actividad libre.
function pintarClasesIngreso(clases) {
  if (!clases.length) return;
  const bloque = document.createElement("div");
  bloque.className = "ingreso-clases";
  bloque.innerHTML = `
    <p class="ingreso-clases-titulo">¿A qué clase va?</p>
    <div class="segmentos" role="group" aria-label="Clases de ahora">${clases
      .map(
        (c) =>
          `<button type="button" class="segmento" data-clase-ingreso="${c.id}" aria-pressed="${c.anotado ? "true" : "false"}">${esc(c.actividad)} <small>${esc(c.desde)}</small></button>`
      )
      .join("")}</div>`;
  ingresoTarjeta.querySelector(".ingreso-tarjeta-acciones").before(bloque);
}

async function tocarClaseIngreso(boton, socio) {
  const url = `/api/clases/${boton.dataset.claseIngreso}/fechas/${hoyISO()}/asistencias`;
  const anotado = boton.getAttribute("aria-pressed") === "true";
  await enviando(boton, () =>
    anotado
      ? api(`${url}/${socio.id}`, { method: "DELETE", error: "No se pudo sacar de la clase." })
      : api(url, { method: "POST", body: { socio_id: socio.id }, error: "No se pudo anotar en la clase." })
  );
  boton.setAttribute("aria-pressed", String(!anotado));
}

// Elegido el socio, se lo vuelve a pedir: la lista puede tener horas y el
// período pudo haber cambiado. Al día pasa solo; lo demás espera a la
// recepción.
async function elegir(socio) {
  ingresoBuscar.value = "";
  cerrarResultados();
  const actual = await api(`/api/socios/${socio.id}`, { error: "No se pudo consultar al socio." });
  if (actual.situacion === "al_dia") await registrarIngreso(actual, { tono: "ok", estado: "Puede pasar" });
  else pintarTarjeta(actual);
}

ingresoTarjeta.addEventListener("click", async (e) => {
  const boton = e.target.closest("button");
  if (!boton || !tarjetaSocio) return;
  const socio = tarjetaSocio;
  if (boton.dataset.claseIngreso) {
    await tocarClaseIngreso(boton, socio).catch(() => {});
  } else if (boton.dataset.accion === "ficha") {
    abrirFicha(socio.id);
  } else if (boton.dataset.accion === "pasar") {
    const detalle = socio.situacion === "por_empezar" ? `Su plan empieza el ${fechaAR(socio.empieza)}.` : undefined;
    await enviando(boton, () => registrarIngreso(socio, { tono: "aviso", estado: "Puede pasar", detalle }));
  } else if (boton.dataset.medio) {
    const resultado = await cobrar(socio, Number(boton.dataset.medio), boton);
    if (!resultado) return;
    await registrarIngreso(resultado.socio, {
      tono: "ok",
      estado: "Puede pasar",
      detalle: `Pagó ${money(resultado.cobrado)} con ${resultado.en}. Al día hasta el ${fechaAR(resultado.socio.al_dia_hasta)}.`
    });
  }
});

document.getElementById("ingresosHoy").addEventListener("click", (e) => {
  const boton = e.target.closest("[data-socio]");
  if (boton) abrirFicha(Number(boton.dataset.socio));
});

/* ---------- Lo que avisa la pantalla de entrada (hist. §144) ---------- */

// La pantalla de la gente es otra ventana de este mismo navegador, con esta
// misma sesión (dominios/entrada.js): avisa por un BroadcastChannel, al
// instante y sin pasar por el servidor. Quien espera queda acá arriba hasta que
// la recepción lo atiende o lo saca.
let avisosEntrada = [];

const QUE_PASA = {
  debe: (s) => badge("status-vencido", `Debe ${money(s.deuda)}`).html,
  por_empezar: (s) => badge("status-aviso", `Empieza el ${fechaAR(s.empieza)}`).html,
  baja: () => badge("", "De baja").html
};

function pintarAvisosEntrada() {
  document.getElementById("entradaAvisosPanel").hidden = avisosEntrada.length === 0;
  document.getElementById("entradaAvisos").innerHTML = avisosEntrada
    .map(
      ({ socio, hora }) => `
    <li class="entrada-aviso" data-socio="${socio.id}">
      <span class="entrada-aviso-texto">
        <span class="entrada-aviso-nombre">${esc(socio.nombre)}</span>
        <span class="entrada-aviso-meta">N° ${esc(socio.numero)} · llegó a las ${esc(hora)}</span>
      </span>
      ${QUE_PASA[socio.situacion]?.(socio) ?? ""}
      <span class="entrada-aviso-acciones">
        <button type="button" class="btn btn-primary btn-chico" data-accion="atender">Atender</button>
        <button type="button" class="btn-icon" data-accion="descartar" aria-label="Ya no espera" title="Ya no espera">${icono("x")}</button>
      </span>
    </li>`
    )
    .join("");
}

function sacarAviso(socioId) {
  avisosEntrada = avisosEntrada.filter((a) => a.socio.id !== socioId);
  pintarAvisosEntrada();
}

// Uno nuevo suena una vez: la recepción puede estar mirando otra cosa.
function sonarAviso() {
  try {
    const audio = new AudioContext();
    const nota = audio.createOscillator();
    const volumen = audio.createGain();
    nota.frequency.value = 880;
    volumen.gain.setValueAtTime(0.12, audio.currentTime);
    volumen.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    nota.connect(volumen).connect(audio.destination);
    nota.start();
    nota.stop(audio.currentTime + 0.35);
    nota.onended = () => audio.close();
  } catch {
    // Sin audio (el navegador no lo permite todavía): queda el aviso escrito.
  }
}

async function llegoALaEntrada({ socio_id: socioId, entra }) {
  if (entra) {
    // Entró solo: a la lista de hoy, y si esperaba (pagó en otro lado), ya no.
    sacarAviso(socioId);
    await cargarIngresosHoy();
    pintarIngresosHoy();
    return;
  }
  // El socio como lo ve la recepción, con lo que debe hoy.
  const socio = await api(`/api/socios/${socioId}`, { error: "No se pudo cargar al socio que espera en la entrada." });
  avisosEntrada = [
    { socio, hora: new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false }) },
    ...avisosEntrada.filter((a) => a.socio.id !== socioId)
  ];
  pintarAvisosEntrada();
  sonarAviso();
}

// El canal es por negocio: cambiar de negocio recarga la página.
if ("BroadcastChannel" in window) {
  new BroadcastChannel(`nexo-entrada-${document.documentElement.dataset.organizacion}`).addEventListener("message", (e) => {
    if (e.data?.socio_id) llegoALaEntrada(e.data);
  });
}

// La pantalla de entrada en otra computadora no llega por el BroadcastChannel:
// con el Ingreso abierto, cada 4 segundos se traen los ingresos de hoy y quién
// espera en la entrada sin poder pasar (desde la vuelta anterior, con la hora
// del servidor). Sin api() para no llenar de avisos si se corta la red.
let esperanDesde = null;
setInterval(async () => {
  if (!location.hash.startsWith("#/ingreso") || document.hidden) return;
  try {
    const traer = (url) => fetch(url).then((r) => (r.ok ? r.json() : null));
    const [ingresos, esperan] = await Promise.all([
      traer("/api/socios/ingresos"),
      traer(`/api/socios/entrada/esperan?desde=${esperanDesde ?? Number.MAX_SAFE_INTEGER}`)
    ]);
    if (ingresos && JSON.stringify(ingresos) !== JSON.stringify(ingresosHoy)) {
      ingresosHoy = ingresos;
      pintarIngresosHoy();
    }
    if (esperan) {
      esperanDesde = esperan.ahora;
      for (const { socio_id: socioId } of esperan.esperan) await llegoALaEntrada({ socio_id: socioId, entra: false });
    }
  } catch {
    // Sin red un momento: lo intenta en la próxima vuelta.
  }
}, 4000);

document.getElementById("entradaAvisos").addEventListener("click", async (e) => {
  const boton = e.target.closest("[data-accion]");
  if (!boton) return;
  const socioId = Number(boton.closest("[data-socio]").dataset.socio);
  const aviso = avisosEntrada.find((a) => a.socio.id === socioId);
  sacarAviso(socioId);
  // La misma tarjeta que si lo buscara: cobrarle o dejarlo pasar.
  if (boton.dataset.accion === "atender" && aviso) await elegir(aviso.socio);
});

// La pantalla de la gente, en otra ventana. Con dos monitores y el permiso
// del navegador (Chrome, Edge), se abre ya en el otro; si no, se arrastra.
// Toda la pantalla se pide con el primer toque en ella.
document.getElementById("btnAbrirEntrada").addEventListener("click", async () => {
  let lugar = "popup,width=900,height=720";
  try {
    if ("getScreenDetails" in window) {
      const { screens, currentScreen } = await window.getScreenDetails();
      const otra = screens.find((pantalla) => pantalla !== currentScreen);
      if (otra) lugar = `popup,left=${otra.availLeft},top=${otra.availTop},width=${otra.availWidth},height=${otra.availHeight}`;
    }
  } catch {
    // Sin permiso para ver las pantallas: se abre al lado.
  }
  const ventana = window.open("/app#/entrada", "nexo-entrada", lugar);
  if (!ventana) avisar("El navegador bloqueó la ventana: permití las ventanas emergentes para Nexo y probá de nuevo.", "atencion");
});

async function entrarAIngreso() {
  await refrescar([cargarSocios(), cargarCuentas(), cargarIngresosHoy()]);
  pintarIngresosHoy();
  pintarAvisosEntrada();
  // Sin socios todavía, la búsqueda no tiene a quién encontrar: se dice.
  document.getElementById("ingresoInicioTexto").innerHTML =
    socios.length === 0
      ? `Todavía no hay socios. <a class="btn-link" href="#/socios/nuevo">Dá de alta al primero</a> y después buscalo acá.`
      : "Escribí su nombre, DNI o número de socio. Si está al día, el ingreso queda anotado solo; si debe, te avisamos antes.";
  if (ingresoTarjeta.hidden) ingresoInicio.hidden = false;
  enfocarBusqueda();
}

/* ---------- Planes (#/planes-socio) ---------- */

const formPlanSocio = document.getElementById("formPlanSocio");
const botonPlan = document.getElementById("formPlanSocioSubmit");
const cancelarPlan = document.getElementById("formPlanSocioCancelar");
const duracionesPlan = document.getElementById("planDuraciones");
const CABEZA_DURACIONES = `<div class="plan-duraciones-cabeza" aria-hidden="true"><span>Meses</span><span>Precio</span></div>`;

function filaDuracion(meses = "", precio = "") {
  return `
  <div class="plan-duracion">
    <input type="number" class="plan-duracion-meses" min="1" max="${MAX_MESES}" step="1" inputmode="numeric" value="${esc(meses)}" aria-label="Cuántos meses dura" />
    <input type="number" class="plan-duracion-precio" min="0" step="0.01" inputmode="decimal" placeholder="0,00" value="${esc(precio)}" aria-label="Precio" />
    <p class="plan-duracion-info"></p>
    <button type="button" class="btn-icon-danger plan-duracion-quitar" title="Quitar esta duración" aria-label="Quitar esta duración">${ICONO_TACHO}</button>
  </div>`;
}

const filasDuracion = () => [...duracionesPlan.querySelectorAll(".plan-duracion")];
function leerFila(fila) {
  const meses = fila.querySelector(".plan-duracion-meses");
  const precio = fila.querySelector(".plan-duracion-precio");
  return { meses: Number(meses.value), precio: Number(precio.value), inputMeses: meses, inputPrecio: precio };
}

// Debajo de cada duración, cómo se llama y cuánto sale por mes, comparado con
// el mensual: lo que ayuda a poner el precio de una duración larga.
function actualizarDuraciones() {
  const filas = filasDuracion();
  const mensual = filas.map(leerFila).find((f) => f.meses === 1 && f.precio > 0);
  for (const fila of filas) {
    const { meses, precio } = leerFila(fila);
    const info = fila.querySelector(".plan-duracion-info");
    if (!Number.isInteger(meses) || meses < 1 || meses > MAX_MESES) {
      info.textContent = "";
      continue;
    }
    const partes = [duracionDe(meses)];
    if (meses > 1 && precio > 0) {
      const porMes = precio / meses;
      partes.push(`${money(porMes)} por mes`);
      if (mensual && porMes < mensual.precio - 0.005) partes.push(`${Math.round((1 - porMes / mensual.precio) * 100)}% menos que el mensual`);
    }
    info.textContent = partes.join(" · ");
  }
  for (const boton of duracionesPlan.querySelectorAll(".plan-duracion-quitar")) boton.disabled = filas.length === 1;
}

function pintarDuracionesPlan(opciones) {
  const filas = opciones.length ? opciones.map((o) => filaDuracion(o.meses, o.precio)) : [filaDuracion(1)];
  duracionesPlan.innerHTML = CABEZA_DURACIONES + filas.join("");
  actualizarDuraciones();
}

function limpiarFormPlan() {
  formPlanSocio.reset();
  formPlanSocio.id.value = "";
  limpiarErrores(formPlanSocio);
  pintarDuracionesPlan([]);
  document.getElementById("formPlanSocioTitulo").textContent = "Nuevo plan";
  botonPlan.textContent = "Agregar plan";
  cancelarPlan.hidden = true;
}

function renderPlanes() {
  const body = document.getElementById("planesSocioBody");
  if (planes.length === 0) {
    body.innerHTML = filaVacia(5, "Todavía no hay planes. Creá el primero acá abajo: por ejemplo, un pase libre mensual y trimestral.");
    return;
  }
  body.innerHTML = planes
    .map((p) => {
      const duraciones = opcionesActivas(p)
        .map((o) => `<span class="duracion-etiqueta">${esc(o.duracion)} <span class="mono">${money(o.precio)}</span></span>`)
        .join("");
      return `
    <tr class="${p.activo ? "" : "fila-pausada"}">
      <td data-label="Plan"><span class="celda-principal">${esc(p.nombre)}</span></td>
      <td data-label="Duraciones y precios" class="celda-wrap"><div class="duraciones-lista">${duraciones}</div></td>
      <td data-label="Socios" class="align-right mono">${esc(p.socios_activos)}</td>
      <td data-label="Estado">${p.activo ? badge("status-cobrado", "Activo").html : badge("", "Pausado").html}</td>
      <td data-label=""><div class="fila-acciones">
        ${botonEditarFila("btn-editar-plan", p.id, "plan")}
        <button type="button" class="btn-link btn-pausar-plan" data-id="${p.id}">${p.activo ? "Pausar" : "Activar"}</button>
        ${p.usado ? "" : `<button type="button" class="btn-link btn-eliminar-plan" data-id="${p.id}">Eliminar</button>`}
      </div></td>
    </tr>`;
    })
    .join("");
}

function editarPlan(plan) {
  limpiarErrores(formPlanSocio);
  formPlanSocio.id.value = plan.id;
  formPlanSocio.nombre.value = plan.nombre;
  pintarDuracionesPlan(opcionesActivas(plan));
  document.getElementById("formPlanSocioTitulo").textContent = `Editar "${plan.nombre}"`;
  botonPlan.textContent = "Guardar cambios";
  cancelarPlan.hidden = false;
  formPlanSocio.nombre.focus();
  formPlanSocio.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function pausarOActivarPlan(plan) {
  if (plan.activo) {
    const siguen =
      plan.socios_activos > 0
        ? ` ${plural(plan.socios_activos, "socio que ya lo tiene lo sigue", "socios que ya lo tienen lo siguen")} pagando.`
        : "";
    const ok = await confirmar({ titulo: "Pausar plan", cuerpo: `"${plan.nombre}" deja de ofrecerse en las altas.${siguen}`, aceptar: "Pausar" });
    if (!ok) return;
  }
  await api(`/api/planes-socio/${plan.id}`, { method: "PATCH", body: { activo: !plan.activo }, error: "No se pudo cambiar el plan." });
  await refrescar([cargarPlanes(), recargar("productos")]);
  renderPlanes();
  avisar(plan.activo ? `"${plan.nombre}" quedó pausado.` : `"${plan.nombre}" volvió a ofrecerse.`, "ok");
}

// Un plan que nunca hizo nadie se elimina (hist. §205); uno que alguien hizo,
// solo se pausa (el botón no aparece).
async function eliminarPlan(plan) {
  const ok = await confirmar({
    titulo: "Eliminar plan",
    cuerpo: `"${plan.nombre}" se borra, con su servicio del catálogo. Nunca lo hizo ningún socio, así que no se pierde nada.`,
    aceptar: "Eliminar",
    destructivo: true
  });
  if (!ok) return;
  await api(`/api/planes-socio/${plan.id}`, { method: "DELETE", error: "No se pudo eliminar el plan." });
  await refrescar([cargarPlanes(), recargar("productos")]);
  renderPlanes();
  avisar(`"${plan.nombre}" quedó eliminado.`, "ok");
}

document.getElementById("planesSocioBody").addEventListener("click", (e) => {
  const boton = e.target.closest(".btn-editar-plan, .btn-pausar-plan, .btn-eliminar-plan");
  if (!boton) return;
  const plan = planes.find((p) => p.id === Number(boton.dataset.id));
  if (boton.classList.contains("btn-editar-plan")) editarPlan(plan);
  else if (boton.classList.contains("btn-eliminar-plan")) eliminarPlan(plan);
  else pausarOActivarPlan(plan);
});

duracionesPlan.addEventListener("input", (e) => {
  if (e.target.matches("input")) limpiarError(e.target);
  actualizarDuraciones();
});
duracionesPlan.addEventListener("click", (e) => {
  const quitar = e.target.closest(".plan-duracion-quitar");
  if (!quitar || filasDuracion().length === 1) return;
  quitar.closest(".plan-duracion").remove();
  actualizarDuraciones();
  filasDuracion().at(-1)?.querySelector(".plan-duracion-precio").focus();
});
document.getElementById("btnAgregarDuracion").addEventListener("click", () => {
  const usados = new Set(filasDuracion().map((f) => leerFila(f).meses));
  const sugerida = DURACIONES_SUGERIDAS.find((m) => !usados.has(m)) ?? "";
  duracionesPlan.insertAdjacentHTML("beforeend", filaDuracion(sugerida));
  actualizarDuraciones();
  const fila = filasDuracion().at(-1);
  fila.querySelector(sugerida ? ".plan-duracion-precio" : ".plan-duracion-meses").focus();
});
cancelarPlan.addEventListener("click", limpiarFormPlan);

formPlanSocio.addEventListener("submit", async (e) => {
  e.preventDefault();
  limpiarErrores(formPlanSocio);
  const nombre = formPlanSocio.nombre.value.trim();
  if (!nombre) {
    marcarError(formPlanSocio.nombre, "Ponele un nombre al plan: es lo que se ve en la recepción.");
    formPlanSocio.nombre.focus();
    return;
  }
  const opciones = [];
  for (const fila of filasDuracion()) {
    const { meses, precio, inputMeses, inputPrecio } = leerFila(fila);
    let error = null;
    let control = inputMeses;
    if (!Number.isInteger(meses) || meses < 1 || meses > MAX_MESES) error = `Escribí cuántos meses dura: de 1 a ${MAX_MESES}.`;
    else if (opciones.some((o) => o.meses === meses)) error = `Ya hay otra duración de ${plural(meses, "mes", "meses")}.`;
    else if (!(precio > 0)) {
      error = "El precio tiene que ser mayor a 0.";
      control = inputPrecio;
    }
    if (error) {
      marcarError(control, error);
      control.focus();
      return;
    }
    opciones.push({ meses, precio });
  }
  const editandoId = formPlanSocio.id.value;
  await enviando(botonPlan, () =>
    api(editandoId ? `/api/planes-socio/${editandoId}` : "/api/planes-socio", {
      method: editandoId ? "PATCH" : "POST",
      body: { nombre, opciones },
      error: "No se pudo guardar el plan."
    })
  );
  // El plan es un servicio del catálogo: Productos también cambió.
  await refrescar([cargarPlanes(), recargar("productos")]);
  renderPlanes();
  limpiarFormPlan();
  avisar(editandoId ? `Plan "${nombre}" actualizado.` : `Plan "${nombre}" creado.`, "ok");
});


/* ---------- Descuentos y combos (#/planes-socio/descuentos) ---------- */

const formDescuento = document.getElementById("formDescuentoSocio");
const botonDescuento = document.getElementById("formDescuentoSocioSubmit");
const cancelarDescuento = document.getElementById("formDescuentoSocioCancelar");
const descuentoCombo = document.getElementById("descuentoCombo");
const descuentoCantidad = document.getElementById("descuentoCantidad");
const descuentoPlanes = document.getElementById("descuentoPlanes");
const descuentoAlguno = document.getElementById("descuentoAlguno");
const descuentoConPrecio = document.getElementById("descuentoConPrecio");

// Un combo (hist. §203): los planes que bajan, y si pide además "alguno de
// estos", los que alcanza con tener uno.
function textoCuandoSeAplica(d) {
  if (d.aplica === "combo") {
    const bajan = d.planes.filter((p) => p.rol !== "alguno").map((p) => p.nombre);
    const alguno = d.planes.filter((p) => p.rol === "alguno").map((p) => p.nombre);
    return `Al combinar ${bajan.join(" + ")}${alguno.length ? ` con ${alguno.join(" o ")}` : ""}`;
  }
  if (d.aplica === "cantidad") return `Desde ${plural(d.minimo_planes, "plan", "planes")}`;
  return "A mano, a quien se lo elijas";
}

const aplicaElegido = () => formDescuento.querySelector('input[name="aplica"]:checked').value;

// Con precio fijo, el combo no lleva porcentaje.
function pintarAplica() {
  const aplica = aplicaElegido();
  const conPrecio = aplica === "combo" && descuentoConPrecio.checked;
  descuentoCombo.hidden = aplica !== "combo";
  descuentoCantidad.hidden = aplica !== "cantidad";
  document.getElementById("descuentoPrecioCampo").hidden = !conPrecio;
  document.getElementById("descuentoPrecioNota").hidden = !conPrecio;
  formDescuento.porcentaje.closest("label").hidden = conPrecio;
}

function chipsDePlanes(lista, nombre, marcados) {
  return lista
    .map(
      (p) => `
        <label class="chip-elegir">
          <input type="checkbox" name="${nombre}" value="${p.id}"${marcados.includes(p.id) ? " checked" : ""} />
          <span>${esc(p.nombre)}</span>
        </label>`
    )
    .join("");
}

// Cómo queda el combo, dicho en una frase mientras se arma (hist. §204).
function pintarResumenCombo() {
  const nota = document.getElementById("descuentoComboResumen");
  const nombres = (nombre) =>
    [...formDescuento.querySelectorAll(`input[name="${nombre}"]:checked`)].map((c) => planes.find((p) => p.id === Number(c.value))?.nombre ?? "");
  const bajan = nombres("plan");
  const alguno = nombres("alguno");
  const unir = (lista, ultimo) => (lista.length < 2 ? lista.join("") : `${lista.slice(0, -1).join(", ")} ${ultimo} ${lista.at(-1)}`);
  const precio = Number(formDescuento.precio_combo.value);
  const pct = Number(formDescuento.porcentaje.value);
  let texto = "";
  if (bajan.length && descuentoConPrecio.checked && precio > 0) {
    texto = `${unir(bajan, "y")} ${bajan.length > 1 ? "juntos cuestan" : "cuesta"} ${money(precio)} por mes`;
  } else if (bajan.length && !descuentoConPrecio.checked && pct > 0) {
    texto = `${unir(bajan, "y")} ${bajan.length > 1 ? "bajan" : "baja"} ${porcentaje(pct)}`;
    if (!alguno.length && bajan.length > 1) texto += " si el socio los hace todos";
  }
  if (texto && alguno.length) texto += ` si el socio también hace ${unir(alguno, "o")}`;
  nota.hidden = !texto;
  nota.textContent = texto ? `Así queda: ${texto}.` : "";
}

function pintarPlanesCombo(marcados = [], alguno = []) {
  const lista = planes.filter((p) => p.activo || marcados.includes(p.id) || alguno.includes(p.id));
  if (lista.length < 2) {
    descuentoPlanes.innerHTML = `<p class="opciones-nota">Para un combo hacen falta al menos dos planes. <a class="btn-link" href="#/planes-socio">Crealos en la pestaña Planes</a>.</p>`;
    descuentoAlguno.innerHTML = "";
    return;
  }
  descuentoPlanes.innerHTML = chipsDePlanes(lista, "plan", marcados);
  descuentoAlguno.innerHTML = chipsDePlanes(lista, "alguno", alguno);
  pintarResumenCombo();
}

function limpiarFormDescuento() {
  formDescuento.reset();
  formDescuento.id.value = "";
  limpiarErrores(formDescuento);
  pintarAplica();
  pintarPlanesCombo();
  document.getElementById("formDescuentoSocioTitulo").textContent = "Nuevo descuento";
  botonDescuento.textContent = "Agregar descuento";
  cancelarDescuento.hidden = true;
}

function renderDescuentos() {
  const body = document.getElementById("descuentosSocioBody");
  if (descuentos.length === 0) {
    body.innerHTML = filaVacia(5, "Todavía no hay descuentos. Armá el primero acá abajo: por ejemplo, un combo de dos actividades.");
    return;
  }
  body.innerHTML = descuentos
    .map(
      (d) => `
    <tr class="${d.activo ? "" : "fila-pausada"}">
      <td data-label="Descuento"><span class="celda-principal">${esc(d.nombre)}</span></td>
      <td data-label="Cuándo se aplica" class="celda-wrap">${esc(textoCuandoSeAplica(d))}</td>
      <td data-label="Cuánto baja" class="align-right mono">${esc(d.precio_combo != null ? `${money(d.precio_combo)} por mes` : porcentaje(d.porcentaje))}</td>
      <td data-label="Estado">${d.activo ? badge("status-cobrado", "Activo").html : badge("", "Pausado").html}</td>
      <td data-label=""><div class="fila-acciones">
        ${botonEditarFila("btn-editar-descuento", d.id, "descuento")}
        <button type="button" class="btn-link btn-pausar-descuento" data-id="${d.id}">${d.activo ? "Pausar" : "Activar"}</button>
      </div></td>
    </tr>`
    )
    .join("");
}

function editarDescuento(d) {
  limpiarErrores(formDescuento);
  formDescuento.id.value = d.id;
  formDescuento.nombre.value = d.nombre;
  formDescuento.porcentaje.value = d.precio_combo != null ? "" : d.porcentaje;
  descuentoConPrecio.checked = d.precio_combo != null;
  formDescuento.precio_combo.value = d.precio_combo ?? "";
  for (const radio of formDescuento.querySelectorAll('input[name="aplica"]')) radio.checked = radio.value === d.aplica;
  formDescuento.minimo_planes.value = d.minimo_planes ?? 2;
  pintarAplica();
  pintarPlanesCombo(
    d.planes.filter((p) => p.rol !== "alguno").map((p) => p.id),
    d.planes.filter((p) => p.rol === "alguno").map((p) => p.id)
  );
  document.getElementById("formDescuentoSocioTitulo").textContent = `Editar "${d.nombre}"`;
  botonDescuento.textContent = "Guardar cambios";
  cancelarDescuento.hidden = false;
  formDescuento.nombre.focus();
  formDescuento.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function pausarOActivarDescuento(d) {
  if (d.activo) {
    const ok = await confirmar({
      titulo: "Pausar descuento",
      cuerpo: `"${d.nombre}" deja de aplicarse desde la próxima cuota de cada socio. Las cuotas que ya se generaron no cambian.`,
      aceptar: "Pausar"
    });
    if (!ok) return;
  }
  await api(`/api/descuentos-socio/${d.id}`, { method: "PATCH", body: { activo: !d.activo }, error: "No se pudo cambiar el descuento." });
  await cargarDescuentos();
  renderDescuentos();
  avisar(d.activo ? `"${d.nombre}" quedó pausado.` : `"${d.nombre}" volvió a aplicarse.`, "ok");
}

document.getElementById("descuentosSocioBody").addEventListener("click", (e) => {
  const boton = e.target.closest(".btn-editar-descuento, .btn-pausar-descuento");
  if (!boton) return;
  const d = descuentos.find((x) => x.id === Number(boton.dataset.id));
  if (boton.classList.contains("btn-editar-descuento")) editarDescuento(d);
  else pausarOActivarDescuento(d);
});

document.getElementById("descuentoAplica").addEventListener("change", () => {
  limpiarErrores(formDescuento);
  pintarAplica();
});
descuentoPlanes.addEventListener("change", () => limpiarError(descuentoPlanes));
descuentoAlguno.addEventListener("change", () => limpiarError(descuentoPlanes));
formDescuento.addEventListener("input", pintarResumenCombo);
formDescuento.addEventListener("change", pintarResumenCombo);
descuentoConPrecio.addEventListener("change", () => {
  limpiarErrores(formDescuento);
  pintarAplica();
  if (descuentoConPrecio.checked) formDescuento.precio_combo.focus();
});
cancelarDescuento.addEventListener("click", limpiarFormDescuento);

formDescuento.addEventListener("submit", async (e) => {
  e.preventDefault();
  limpiarErrores(formDescuento);
  const nombre = formDescuento.nombre.value.trim();
  const valor = Number(formDescuento.porcentaje.value);
  const aplica = aplicaElegido();
  const error = (control, texto) => {
    marcarError(control, texto);
    (control.matches("input") ? control : control.querySelector("input"))?.focus();
  };
  if (!nombre) return error(formDescuento.nombre, "Ponele un nombre: es lo que se ve en la ficha del socio.");
  const conPrecio = aplica === "combo" && descuentoConPrecio.checked;
  const precio = Number(formDescuento.precio_combo.value);
  if (conPrecio && !(precio > 0)) return error(formDescuento.precio_combo, "Escribí lo que cuesta el combo por mes.");
  if (!conPrecio && (!(valor > 0) || valor > 100)) return error(formDescuento.porcentaje, "El porcentaje tiene que ser de más de 0 y hasta 100.");
  const cuerpo = { nombre, aplica, ...(conPrecio ? { precio_combo: precio } : { porcentaje: valor }) };
  if (aplica === "combo") {
    cuerpo.planes = [...descuentoPlanes.querySelectorAll('input[name="plan"]:checked')].map((c) => Number(c.value));
    cuerpo.alguno = [...descuentoAlguno.querySelectorAll('input[name="alguno"]:checked')].map((c) => Number(c.value));
    if (!cuerpo.planes.length) return error(descuentoPlanes, "Elegí qué planes bajan de precio.");
    if (cuerpo.planes.some((id) => cuerpo.alguno.includes(id))) return error(descuentoPlanes, "Un plan va arriba o abajo, no en los dos.");
    if (cuerpo.planes.length + cuerpo.alguno.length < 2) return error(descuentoPlanes, "Elegí al menos dos planes para el combo.");
  }
  if (aplica === "cantidad") {
    cuerpo.minimo_planes = Number(formDescuento.minimo_planes.value);
    if (!Number.isInteger(cuerpo.minimo_planes) || cuerpo.minimo_planes < 2) {
      return error(formDescuento.minimo_planes, "Tiene que ser desde 2 planes o más.");
    }
  }
  const editandoId = formDescuento.id.value;
  await enviando(botonDescuento, () =>
    api(editandoId ? `/api/descuentos-socio/${editandoId}` : "/api/descuentos-socio", {
      method: editandoId ? "PATCH" : "POST",
      body: cuerpo,
      error: "No se pudo guardar el descuento."
    })
  );
  await cargarDescuentos();
  renderDescuentos();
  limpiarFormDescuento();
  avisar(editandoId ? `Descuento "${nombre}" actualizado.` : `Descuento "${nombre}" creado.`, "ok");
});

/* ---------- La vista Planes y sus pestañas ---------- */

// Cada pestaña trae lo suyo al entrar: los descuentos necesitan los planes
// para armar los combos.
async function abrirPlanes(subruta) {
  const pestana = subruta === "descuentos" ? "descuentos" : "planes";
  // Una subruta que no existe no queda en la barra de direcciones.
  if (subruta && subruta !== pestana) history.replaceState(null, "", "#/planes-socio");
  for (const seccion of document.querySelectorAll(".planes-pestana")) seccion.hidden = seccion.dataset.pestana !== pestana;
  for (const enlace of document.querySelectorAll(".planes-menu .segmento")) {
    if (enlace.dataset.pestana === pestana) enlace.setAttribute("aria-current", "page");
    else enlace.removeAttribute("aria-current");
  }
  if (pestana === "planes") {
    limpiarFormPlan();
    tablaCargando("planesSocioBody", 5, 2);
    await Promise.all([cargarPlanes(), cargarCobroCuotas()]);
    renderPlanes();
  } else {
    tablaCargando("descuentosSocioBody", 5, 2);
    await Promise.all([cargarPlanes(), cargarDescuentos()]);
    limpiarFormDescuento();
    renderDescuentos();
  }
}

/* ---------- Cuándo se cobra la cuota (hist. §240) ---------- */

const formCobroCuotas = document.getElementById("formCobroCuotas");

async function cargarCobroCuotas() {
  const { si_viene: siViene } = await api("/api/socios/cobro-cuotas", { error: "No se pudo cargar cuándo se cobra la cuota." });
  formCobroCuotas.si_viene.value = siViene ? "si" : "no";
}

// Se guarda al elegir. Volver a "todos los meses" no le cobra a nadie los
// meses que no vino: arranca desde el de hoy.
formCobroCuotas.addEventListener("change", async () => {
  const siViene = formCobroCuotas.si_viene.value === "si";
  try {
    await api("/api/socios/cobro-cuotas", { method: "PUT", body: { si_viene: siViene }, error: "No se pudo guardar." });
  } catch {
    formCobroCuotas.si_viene.value = siViene ? "no" : "si";
    return;
  }
  avisar(siViene ? "Listo: la cuota se cobra solo los meses que el socio viene." : "Listo: la cuota se genera sola cada mes.", "ok");
  recargar("socios");
});

/* ---------- Vistas ---------- */

alEntrarEnVista("ingreso", entrarAIngreso);
alEntrarEnVista("planes-socio", abrirPlanes);

// Hacer socio a una consulta (dominios/crm.js): el alta de siempre, con sus
// datos ya puestos.
registrar("nuevo:socio", (consulta) => {
  consultaPendiente = consulta;
  // Con el alta ya abierta el hash no cambia: se la vuelve a abrir a mano.
  if (location.hash === "#/socios/nuevo") abrirAlta();
  else location.hash = "#/socios/nuevo";
});

// Después de cobrar desde Cuotas (dominios/cuotas.js): la lista, al día.
registrar("cargar:socios", async () => {
  await cargarSocios();
  renderLista();
});

alEntrarEnVista("socios", async (subruta) => {
  if (subruta === "nuevo") {
    await abrirAlta();
    return;
  }
  // Una subruta que no existe no queda en la barra de direcciones.
  if (subruta) history.replaceState(null, "", "#/socios");
  document.getElementById("socioAlta").hidden = true;
  document.getElementById("sociosLista").hidden = false;
  tablaCargando("sociosBody", 6);
  await refrescar([cargarSocios(), cargarPlanes()]);
  renderLista();
});
