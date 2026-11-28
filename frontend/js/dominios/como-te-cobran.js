/**
 * dominios/como-te-cobran.js
 * "¿Cómo te cobran?" (hist. §236), el primer paso de la guía: un negocio nuevo
 * nace solo con la caja y el efectivo, y acá dice de qué otras formas le
 * pagan, adónde le cae esa plata y lo que le cobra cada una. Son cuatro
 * pasos en una página de Configuración y un solo POST al final
 * (/api/medios-cobro/armar), que crea las cuentas y los medios juntos.
 *
 * Mercado Pago no es una forma de cobrar sino adónde cae la plata (hist.
 * §172): el QR se anota como transferencia a esa cuenta, y con la cuenta
 * conectada el mostrador muestra el QR.
 */

import { api } from "../core/api.js";
import { esc } from "../core/formato.js";
import { icono } from "../core/iconos.js";
import { avisar } from "../core/ui.js";
import { registrar } from "../core/registro.js";
import { mostrarVista } from "../core/router.js";

const form = document.getElementById("formComoTeCobran");
const cuerpo = document.getElementById("cobranCuerpo");
const numero = document.getElementById("cobranPasoNum");
const atras = document.getElementById("btnCobranAtras");
const seguir = document.getElementById("btnCobranSeguir");

// Las formas de cobrar que no son efectivo. `medio` es el que se crea; el QR
// no tiene uno propio (va como Transferencia a Mercado Pago).
const FORMAS = [
  { clave: "transferencia", nombre: "Transferencia", desc: "Te pasan la plata a tu banco o a tu Mercado Pago.", icono: "repeat", medio: "transferencia" },
  { clave: "debito", nombre: "Tarjeta de débito", desc: "Con el posnet o el lector de tu banco.", icono: "credit-card", medio: "debito" },
  { clave: "credito", nombre: "Tarjeta de crédito", desc: "En un pago o en cuotas.", icono: "credit-card", medio: "credito" },
  { clave: "qr", nombre: "QR de Mercado Pago", desc: "El cliente escanea y paga. Entra en tu Mercado Pago.", icono: "scan-barcode" },
  { clave: "billetera", nombre: "Otra billetera", desc: "MODO, Cuenta DNI, Ualá o la que uses.", icono: "wallet", medio: "billetera" }
];
const NOMBRE_MEDIO = { transferencia: "Transferencia", debito: "Débito", credito: "Crédito", billetera: "Billetera virtual" };
const CUOTAS = [1, 3, 6, 12];

// Adónde puede caer la plata. `tipo` es el de la cuenta de Caja.
const CUENTAS = [
  { clave: "banco", tipo: "banco", titulo: "Una cuenta de banco", desc: "Donde te depositan las tarjetas y las transferencias.", nombre: "Banco", ejemplo: "Banco Galicia, Santander…" },
  { clave: "mp", tipo: "mercadopago", titulo: "Mercado Pago", desc: "Tu cuenta de Mercado Pago.", nombre: "Mercado Pago", ejemplo: "Mercado Pago" },
  { clave: "otra", tipo: "otro", titulo: "Otra cuenta", desc: "Ualá, Naranja X, Brubank o la que uses.", nombre: "", ejemplo: "Ualá, Naranja X…" }
];

let paso = 0;
let estado;
let yaCobra = [];

function empezar() {
  estado = {
    formas: new Set(),
    cuentas: Object.fromEntries(CUENTAS.map((c) => [c.clave, { elegida: false, nombre: c.nombre }])),
    destino: {},
    comision: {},
    cuotas: new Set([1, 3, 6])
  };
  paso = 0;
}

// Los medios que se van a crear: el QR suma la transferencia si no estaba.
function mediosElegidos() {
  const medios = FORMAS.filter((f) => f.medio && estado.formas.has(f.clave)).map((f) => f.medio);
  if (estado.formas.has("qr") && !medios.includes("transferencia")) medios.unshift("transferencia");
  return medios;
}
const soloEfectivo = () => estado.formas.size === 0;
const cuentasElegidas = () => CUENTAS.filter((c) => estado.cuentas[c.clave].elegida);
const nombreCuenta = (clave) => estado.cuentas[clave].nombre.trim();

// Adónde va cada medio de partida: las tarjetas al banco, la billetera a otra
// cuenta, la transferencia al banco o a Mercado Pago.
function destinoDePartida(medio) {
  const hay = (clave) => estado.cuentas[clave].elegida;
  const orden = {
    transferencia: estado.formas.has("qr") && !hay("banco") ? ["mp", "banco", "otra"] : ["banco", "mp", "otra"],
    debito: ["banco", "mp", "otra"],
    credito: ["banco", "mp", "otra"],
    billetera: ["otra", "mp", "banco"]
  }[medio];
  return orden.find(hay);
}

// `deshabilitada`: va sí o sí (el efectivo, Mercado Pago con el QR), así que
// se ve elegida y no se puede sacar.
function tarjeta({ tipo, nombre, valor, marcada, deshabilitada = false, titulo, desc, icon }) {
  return `
    <label class="opcion-tarjeta${deshabilitada ? " is-fija" : ""}">
      <input type="${tipo}" name="${nombre}" value="${esc(valor)}"${marcada ? " checked" : ""}${deshabilitada ? " disabled" : ""} />
      <span class="opcion-tarjeta-icono">${icono(icon)}</span>
      <span class="opcion-tarjeta-texto">
        <span class="opcion-tarjeta-nombre">${esc(titulo)}</span>
        <span class="opcion-tarjeta-desc">${esc(desc)}</span>
      </span>
      <span class="opcion-tarjeta-check">${icono("check")}</span>
    </label>`;
}

/* ---------- Los pasos ---------- */

function pasoFormas() {
  return `
    <fieldset class="opciones">
      <legend>¿De qué otras formas te pagan?</legend>
      <p class="opciones-nota">El efectivo ya está: entra en la caja del local. Marcá todo lo demás que aceptás.</p>
      ${yaCobra.length ? `<p class="opciones-nota">Ya cobrás con ${esc(yaCobra.join(", "))}: lo que elijas acá se suma.</p>` : ""}
      <div class="opciones-tarjetas">
        ${tarjeta({ tipo: "checkbox", nombre: "forma", valor: "efectivo", marcada: true, deshabilitada: true, titulo: "Efectivo", desc: "Siempre. Entra en la caja.", icon: "banknote" })}
        ${FORMAS.map((f) =>
          tarjeta({ tipo: "checkbox", nombre: "forma", valor: f.clave, marcada: estado.formas.has(f.clave), titulo: f.nombre, desc: f.desc, icon: f.icono })
        ).join("")}
      </div>
    </fieldset>`;
}

// Cada cuenta para elegir, con su nombre debajo cuando está elegida. La de
// Mercado Pago va sí o sí con el QR.
function tarjetaCuenta(c, conQr) {
  const forzada = c.clave === "mp" && conQr;
  const elegida = estado.cuentas[c.clave].elegida || forzada;
  const opcion = tarjeta({
    tipo: "checkbox",
    nombre: "cuenta",
    valor: c.clave,
    marcada: elegida,
    deshabilitada: forzada,
    titulo: c.titulo,
    desc: forzada ? "La del QR: lo que te pagan con él entra acá." : c.desc,
    icon: c.clave === "banco" ? "building-2" : "wallet"
  });
  return `
    <div class="cobran-cuenta${elegida ? " is-elegida" : ""}">
      <div class="opciones-tarjetas">${opcion}</div>
      <label class="cobran-cuenta-nombre"${elegida ? "" : " hidden"}>Nombre de la cuenta
        <input type="text" data-nombre="${esc(c.clave)}" maxlength="60" autocomplete="off" value="${esc(estado.cuentas[c.clave].nombre)}" placeholder="${esc(c.ejemplo)}" />
      </label>
    </div>`;
}

function pasoCuentas() {
  const conQr = estado.formas.has("qr");
  const tarjetas = CUENTAS.map((c) => tarjetaCuenta(c, conQr)).join("");
  return `
    <fieldset class="opciones">
      <legend>¿Adónde te cae esa plata?</legend>
      <p class="opciones-nota">Cada una es una cuenta en Caja, con su saldo. Ponele el nombre con el que la reconocés.</p>
      <div class="cobran-cuentas">${tarjetas}</div>
    </fieldset>`;
}

function pasoDetalle() {
  const cuentas = cuentasElegidas();
  const unaSola = cuentas.length === 1;
  const filas = mediosElegidos().map((medio) => {
    const destino = estado.destino[medio] ?? destinoDePartida(medio);
    estado.destino[medio] = destino;
    const conComision = medio !== "transferencia";
    return `
      <div class="cobran-medio">
        <p class="cobran-medio-nombre">${esc(NOMBRE_MEDIO[medio])}</p>
        ${unaSola ? `<p class="campo-ayuda">Entra en ${esc(nombreCuenta(cuentas[0].clave))}.</p>` : ""}
        <div class="form-fila"${unaSola && !conComision ? " hidden" : ""}>
          ${
            unaSola
              ? ""
              : `<label>Entra en
                  <select data-destino="${medio}">
                    ${cuentas.map((c) => `<option value="${esc(c.clave)}"${c.clave === destino ? " selected" : ""}>${esc(nombreCuenta(c.clave))}</option>`).join("")}
                  </select>
                </label>`
          }
          ${
            conComision
              ? `<label>Te cobran de comisión
                  <span class="campo-sufijo"><input type="number" data-comision="${medio}" min="0" max="100" step="0.01" inputmode="decimal" value="${esc(estado.comision[medio] ?? "")}" placeholder="0" /><span aria-hidden="true">%</span></span>
                </label>`
              : ""
          }
        </div>
        ${
          medio === "transferencia" && estado.formas.has("qr")
            ? `<p class="campo-ayuda">Lo que te pagan con el QR se anota como transferencia: al cobrar elegís que cayó en Mercado Pago. Si conectás tu cuenta, el mostrador te muestra el QR con el importe.</p>`
            : ""
        }
        ${
          medio === "credito"
            ? `<fieldset class="cobran-cuotas">
                <legend>¿En cuántas cuotas?</legend>
                <div class="chips-elegir">
                  ${CUOTAS.map(
                    (n) => `<label class="chip-elegir"><input type="checkbox" data-cuotas="${n}"${estado.cuotas.has(n) ? " checked" : ""} /> ${n === 1 ? "1 pago" : `${n} cuotas`}</label>`
                  ).join("")}
                </div>
              </fieldset>`
            : ""
        }
      </div>`;
  });
  return `
    <fieldset class="opciones">
      <legend>Cada forma de pago</legend>
      <p class="opciones-nota">La comisión es lo que se queda quien procesa el pago: Nexo la anota sola como un gasto de cada venta. Si no la sabés, dejala en 0 y la cargás después.</p>
      ${filas.join("")}
    </fieldset>`;
}

function pasoResumen() {
  const filas = [["Efectivo", "La caja del local", ""]];
  for (const medio of mediosElegidos()) {
    const comision = Number(estado.comision[medio]) || 0;
    const extra = [
      medio === "credito" ? [...estado.cuotas].sort((a, b) => a - b).map((n) => (n === 1 ? "1 pago" : `${n} cuotas`)).join(", ") : "",
      comision ? `${String(comision).replace(".", ",")} % de comisión` : ""
    ].filter(Boolean);
    filas.push([NOMBRE_MEDIO[medio], nombreCuenta(estado.destino[medio]), extra.join(" · ")]);
  }
  return `
    <div class="cobran-resumen">
      <p class="opciones-nota">${soloEfectivo() ? "Por ahora cobrás solo en efectivo. Si después sumás otra forma de pago, la agregás en Medios de cobro." : "Así vas a cobrar en el mostrador, en Ventas y en las cuotas:"}</p>
      <ul class="cobran-resumen-lista">
        ${filas
          .map(
            ([medio, cuenta, extra]) => `
          <li>
            <span class="cobran-resumen-medio">${esc(medio)}</span>
            <span class="cobran-resumen-flecha" aria-hidden="true">${icono("chevron-right")}</span>
            <span class="cobran-resumen-cuenta">${esc(cuenta)}${extra ? `<span class="celda-meta">${esc(extra)}</span>` : ""}</span>
          </li>`
          )
          .join("")}
      </ul>
      ${estado.formas.has("qr") ? `<p class="campo-ayuda">Para que el mostrador muestre el QR con el importe, conectá tu cuenta en Configuración → Mercado Pago.</p>` : ""}
    </div>`;
}

// Los pasos que tocan: con solo efectivo, del primero al resumen.
const PASOS = [pasoFormas, pasoCuentas, pasoDetalle, pasoResumen];
const pasosQueVan = () => (soloEfectivo() ? [0, 3] : [0, 1, 2, 3]);

// Cuántos pasos van depende de lo que se marca en el primero.
function pintarNumero() {
  const van = pasosQueVan();
  numero.textContent = `Paso ${van.indexOf(paso) + 1} de ${van.length}`;
}

function pintarPaso() {
  const lugar = pasosQueVan().indexOf(paso);
  pintarNumero();
  cuerpo.innerHTML = PASOS[paso]();
  atras.hidden = lugar === 0;
  seguir.textContent = paso === 3 ? "Listo, guardar" : "Seguir";
}

/* ---------- Lo que se toca ---------- */

cuerpo.addEventListener("change", (e) => {
  const el = e.target;
  if (el.name === "forma") {
    estado.formas[el.checked ? "add" : "delete"](el.value);
    pintarNumero();
  } else if (el.name === "cuenta") {
    estado.cuentas[el.value].elegida = el.checked;
    const caja = el.closest(".cobran-cuenta");
    caja.classList.toggle("is-elegida", el.checked);
    const campo = caja.querySelector(".cobran-cuenta-nombre");
    campo.hidden = !el.checked;
    if (el.checked) campo.querySelector("input").focus();
  } else if (el.dataset.destino) {
    estado.destino[el.dataset.destino] = el.value;
  } else if (el.dataset.cuotas) {
    estado.cuotas[el.checked ? "add" : "delete"](Number(el.dataset.cuotas));
  }
});
cuerpo.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.nombre) estado.cuentas[el.dataset.nombre].nombre = el.value;
  else if (el.dataset.comision) estado.comision[el.dataset.comision] = el.value;
});

// Lo que falta para pasar al siguiente, o null.
function falta() {
  if (paso === 1) {
    if (estado.formas.has("qr")) estado.cuentas.mp.elegida = true;
    const cuentas = cuentasElegidas();
    if (!cuentas.length) return "Elegí al menos una cuenta adonde te cae la plata.";
    if (cuentas.some((c) => !nombreCuenta(c.clave))) return "Ponele un nombre a cada cuenta que elegiste.";
    const nombres = cuentas.map((c) => nombreCuenta(c.clave).toLocaleLowerCase("es"));
    if (new Set(nombres).size < nombres.length) return "Dos cuentas tienen el mismo nombre.";
    if (nombres.includes("efectivo")) return "«Efectivo» es la caja: elegí otro nombre para la cuenta.";
  }
  if (paso === 2) {
    if (estado.formas.has("credito") && !estado.cuotas.size) return "Elegí en cuántas cuotas aceptás la tarjeta de crédito.";
    for (const medio of mediosElegidos()) {
      const n = Number(estado.comision[medio] || 0);
      if (!Number.isFinite(n) || n < 0 || n > 100) return `La comisión de ${NOMBRE_MEDIO[medio]} tiene que estar entre 0 y 100 %.`;
    }
  }
  return null;
}

function mover(hacia) {
  const van = pasosQueVan();
  const lugar = van.indexOf(paso);
  // Una cuenta que se sacó no puede seguir siendo el destino de un medio.
  if (paso === 1) {
    for (const medio of Object.keys(estado.destino)) {
      if (!estado.cuentas[estado.destino[medio]]?.elegida) delete estado.destino[medio];
    }
  }
  paso = van[Math.min(Math.max(lugar + hacia, 0), van.length - 1)];
  pintarPaso();
  window.scrollTo(0, 0);
  cuerpo.querySelector("input:not([disabled]), select")?.focus();
}

atras.addEventListener("click", () => mover(-1));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const error = falta();
  if (error) {
    avisar(error, "error");
    return;
  }
  if (paso !== 3) {
    mover(1);
    return;
  }
  const medios = mediosElegidos();
  const usadas = new Set(medios.map((m) => estado.destino[m]));
  const body = {
    cuentas: cuentasElegidas()
      .filter((c) => usadas.has(c.clave) || (c.clave === "mp" && estado.formas.has("qr")))
      .map((c) => ({ clave: c.clave, nombre: nombreCuenta(c.clave), tipo: c.tipo })),
    medios: medios.map((medio) => ({
      nombre: NOMBRE_MEDIO[medio],
      tipo: medio,
      cuenta: estado.destino[medio],
      comision_pct: estado.comision[medio] || 0,
      planes: medio === "credito" ? [...estado.cuotas].sort((a, b) => a - b).map((cuotas) => ({ cuotas })) : []
    }))
  };
  seguir.disabled = true;
  try {
    await api("/api/medios-cobro/armar", { method: "POST", body, error: "No se pudo guardar cómo te cobran." });
  } finally {
    seguir.disabled = false;
  }
  avisar(soloEfectivo() ? "Listo: cobrás en efectivo." : "Listo: ya podés cobrar con todo eso.", "ok");
  empezar();
  mostrarVista("dashboard");
});

async function pintar() {
  empezar();
  const medios = await api("/api/medios-cobro", { error: "No se pudieron cargar los medios de cobro." });
  yaCobra = medios.filter((m) => m.activo && m.tipo !== "efectivo").map((m) => m.nombre);
  pintarPaso();
}

registrar("pintar:como-te-cobran", pintar);
