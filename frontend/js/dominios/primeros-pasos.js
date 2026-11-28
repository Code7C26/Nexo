/**
 * dominios/primeros-pasos.js
 * La guía de primeros pasos del Resumen (hist. §81): para quien abre Nexo por
 * primera vez, lo que conviene cargar para dejarlo listo, en orden y según los
 * módulos del negocio. Cada paso se da por hecho con lo que ya hay cargado
 * (GET /api/negocio/primeros-pasos), no con un tilde a mano.
 *
 * Es del admin, como el Resumen. Se puede ocultar (por negocio, en este
 * navegador) y desaparece sola cuando está todo hecho.
 */

import { esAdmin, esc } from "../core/formato.js";
import { api } from "../core/api.js";
import { formatear, t } from "../core/idioma.js";
import { icono } from "../core/iconos.js";
import { moduloActivo, negocio, termino } from "../core/negocio.js";
import { alEntrarEnVista, invocar, recargar } from "../core/registro.js";
import { mostrarVista } from "../core/router.js";

const panel = document.getElementById("primerosPasos");
const claveOculto = () => `nexo.primerosPasos.oculto.${document.documentElement.dataset.organizacion}`;

// El paso de una función va si está prendida y viene con el tipo de negocio:
// una tienda online que prendió los socios no arranca por "Creá tus planes".
// Cuál de las dos ventas (mostrador o alta) sigue solo lo prendido.
function deSuTipo(modulo) {
  const tipo = negocio.perfiles?.tipos.find((t) => t.clave === negocio.rubro);
  return moduloActivo(modulo) && (!tipo || tipo.modulos.includes(modulo));
}

// Cada paso: qué hacer, para qué, si ya está, y adónde lleva (una vista y, si
// hay, el botón que abre el alta, o un hash con subruta).
function pasos(c) {
  const lista = [
    // Lo primero (hist. §236): el negocio nace cobrando solo en efectivo.
    {
      titulo: "Contanos cómo te cobran",
      detalle: "Transferencia, tarjetas, el QR de Mercado Pago: de qué formas te pagan y adónde te cae la plata. Hasta entonces cobrás en efectivo.",
      hecho: c.cobros,
      hash: "#/configuracion/como-te-cobran"
    },
    {
      titulo: "Completá los datos de tu negocio",
      detalle: "El CUIT, la dirección y el teléfono que salen en tus presupuestos y facturas.",
      hecho: c.datos_negocio,
      hash: "#/configuracion/negocio"
    },
    // Para quien contestó en el alta que su negocio ya venía funcionando
    // (handoff 8c): queda hecho con cualquier parte cargada.
    ...(c.ya_funcionaba
      ? [
          {
            titulo: "Cargá lo que ya tenías",
            detalle: "Tu stock con lo que te costó, lo que te deben, lo que debés y la plata de hoy, para arrancar con tus números reales.",
            hecho: c.carga_inicial,
            hash: "#/configuracion/lo-que-tenias"
          }
        ]
      : []),
    {
      titulo: `Cargá tu primer ${termino("singular")}`,
      detalle: `Lo que vendés, con su precio. Después podés sumar ${termino("plural")} de a uno o editarlos en lote.`,
      hecho: c.catalogo > 0,
      vista: "productos",
      boton: "btnNuevoProducto"
    }
  ];
  // Venta online (hist. §128): justo después del catálogo, que es lo que se
  // publica. Queda hecho con una tienda conectada o con una venta anotada
  // por Instagram, WhatsApp u otro canal de internet.
  if (deSuTipo("canales")) {
    lista.push({
      titulo: "Conectá tu tienda online",
      detalle: "Tienda Nube o Mercado Libre: el stock y los precios se actualizan solos, y cada pedido entra como venta. Si vendés por Instagram o WhatsApp, anotá por dónde al cargar la venta.",
      hecho: c.venta_online,
      hash: "#/configuracion/tienda-nube"
    });
  }
  // Con stock y sin costo (lo que entró de una tienda que no lo tenía), cada
  // venta saldría con toda la plata de ganancia. Se carga en la planilla de
  // "Lo que ya tenías", que deja el costo en el historial.
  if (moduloActivo("stock") && c.con_stock > 0) {
    lista.push({
      titulo: `Cargá lo que te costó cada ${termino("singular")}`,
      detalle: !c.sin_costo
        ? "Con el costo, Nexo sabe cuánto ganás en cada venta."
        : c.sin_costo === 1
          ? "Hay uno con stock y sin costo: sin él, Nexo no sabe cuánto ganás cuando lo vendés."
          : `Hay ${c.sin_costo} con stock y sin costo: sin él, Nexo no sabe cuánto ganás cuando los vendés.`,
      hecho: !c.sin_costo,
      hash: "#/configuracion/stock-inicial"
    });
  }
  if (deSuTipo("socios")) {
    lista.push(
      {
        titulo: "Creá tus planes",
        detalle: "Musculación, funcional o pase libre, con el precio de cada duración.",
        hecho: c.planes > 0,
        hash: "#/planes-socio"
      },
      { titulo: "Anotá a tu primer socio", detalle: "Sus cuotas se arman solas desde el día del alta.", hecho: c.socios > 0, hash: "#/socios/nuevo" }
    );
  }
  lista.push({
    titulo: "Cargá un cliente",
    detalle: "Con sus datos y su condición de pago, para venderle a cuenta corriente.",
    hecho: c.clientes > 0,
    vista: "clientes",
    boton: "btnNuevoCliente"
  });
  if (deSuTipo("crm")) {
    lista.push({
      titulo: "Anotá tu primera consulta",
      detalle: "Quién te preguntó, qué busca y cuándo volver a escribirle: Nexo te lo recuerda.",
      hecho: c.consultas > 0,
      vista: "clientes",
      boton: "btnNuevaConsulta"
    });
  }
  if (deSuTipo("trabajos")) {
    lista.push({
      titulo: "Programá tu primer trabajo",
      detalle: "Qué hay que hacer, cuándo y quién; al terminarlo, se cobra.",
      hecho: c.trabajos > 0,
      vista: "trabajos",
      boton: "btnNuevoTrabajo"
    });
  }
  if (deSuTipo("abonos")) {
    lista.push({
      titulo: "Cargá un abono",
      detalle: "Un servicio que un cliente te paga todos los meses.",
      hecho: c.abonos > 0,
      vista: "abonos",
      boton: "btnNuevoAbono"
    });
  }
  lista.push(
    moduloActivo("pos")
      ? {
          titulo: "Hacé tu primera venta en el mostrador",
          detalle: "Abrí la caja, buscá lo que se lleva y cobrá en efectivo, con tarjeta o con transferencia.",
          hecho: c.ventas > 0,
          vista: "pos"
        }
      : {
          titulo: "Registrá tu primera venta",
          detalle: moduloActivo("stock")
            ? "Descuenta el stock y, si no te pagan en el acto, queda en la cuenta del cliente."
            : "Si no te pagan en el acto, queda en la cuenta del cliente hasta que la cobres.",
          hecho: c.ventas > 0,
          vista: "ventas",
          boton: "btnNuevaVenta"
        },
    {
      titulo: "Sumá a alguien de tu equipo",
      detalle: "Cada persona entra con su mail, y ve lo que le corresponde a su rol.",
      hecho: c.usuarios > 1,
      hash: "#/configuracion/usuarios"
    }
  );
  return lista;
}

function pintar(lista) {
  const hechos = lista.filter((p) => p.hecho).length;
  const total = lista.length;
  const faltan = total - hechos;
  const siguiente = lista.findIndex((p) => !p.hecho);
  panel.innerHTML = `
    <div class="primeros-pasos-head">
      <div>
        <h2>Primeros pasos</h2>
        <p class="primeros-pasos-sub">${
          hechos === 0
            ? "Cargá esto y Nexo queda listo para trabajar."
            : formatear("Llevás {0} de {1}. {2}", hechos, total, faltan === 1 ? t("Te falta uno.") : formatear("Te faltan {0}.", faltan))
        }</p>
      </div>
      <button type="button" class="btn-link" data-ocultar>Ocultar la guía</button>
    </div>
    <div class="primeros-pasos-barra" role="progressbar" aria-label="Primeros pasos" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${hechos}">
      <span style="width: ${(hechos / total) * 100}%"></span>
    </div>
    <ol class="primeros-pasos-lista">
      ${lista
        .map(
          (p, i) => `
        <li class="primeros-paso${p.hecho ? " es-hecho" : ""}${i === siguiente ? " es-siguiente" : ""}">
          <span class="primeros-paso-marca" aria-hidden="true">${p.hecho ? icono("check") : i + 1}</span>
          <div class="primeros-paso-texto">
            <strong>${esc(p.titulo)}</strong>
            <span>${esc(p.detalle)}</span>
          </div>
          ${
            p.hecho
              ? '<span class="visualmente-oculto">Hecho</span>'
              : `<button type="button" class="btn ${i === siguiente ? "btn-primary" : "btn-secundario"}" data-paso="${i}">${
                  i === siguiente ? "Empezar" : "Ir"
                } ${icono("chevron-right")}</button>`
          }
        </li>`
        )
        .join("")}
    </ol>`;
  panel.hidden = false;

  panel.querySelector("[data-ocultar]").addEventListener("click", () => {
    localStorage.setItem(claveOculto(), "1");
    panel.hidden = true;
  });
  panel.querySelectorAll("[data-paso]").forEach((boton) => {
    boton.addEventListener("click", () => {
      const paso = lista[Number(boton.dataset.paso)];
      if (paso.hash) {
        location.hash = paso.hash;
        return;
      }
      mostrarVista(paso.vista);
      // El alta se abre recién con la vista en pantalla: su modal lee los
      // catálogos que la vista ya cargó.
      if (paso.boton) setTimeout(() => document.getElementById(paso.boton)?.click(), 0);
    });
  });
}

async function cargarPrimerosPasos() {
  // En un negocio de ejemplo ("Probar sin registrarse") ya está todo armado,
  // y sumar gente pide una cuenta de verdad.
  if (!esAdmin() || document.documentElement.hasAttribute("data-ejemplo") || localStorage.getItem(claveOculto())) {
    panel.hidden = true;
    return;
  }
  // Con un deep-link al Resumen el negocio todavía no llegó, y los pasos
  // dependen de sus módulos.
  const [conteos] = await Promise.all([api("/api/negocio/primeros-pasos"), negocio.id ? null : recargar("negocio")]);
  const lista = pasos(conteos);
  if (lista.every((p) => p.hecho)) {
    panel.hidden = true;
    return;
  }
  pintar(lista);
}

// El Resumen tiene un solo handler de entrada (core/registro.js guarda uno por
// vista): también pinta "Para hoy" de las consultas (dominios/crm.js).
// La primera vez, esto y "Para hoy" aparecían arriba cuando el tablero ya
// estaba y lo empujaban entero para abajo (hist. §220). Hasta que los dos se
// resuelven, lo de abajo espera invisible (con su lugar), con un tope para
// que nunca quede escondido.
const vistaResumen = panel.closest(".view");
let primeraEntrada = true;
alEntrarEnVista("dashboard", () => {
  const arriba = Promise.allSettled([cargarPrimerosPasos(), invocar("pintar:paraHoyResumen")]);
  if (!primeraEntrada) return;
  primeraEntrada = false;
  vistaResumen.classList.add("esperando-arriba");
  Promise.race([arriba, new Promise((listo) => setTimeout(listo, 1500))]).then(() =>
    vistaResumen.classList.remove("esperando-arriba")
  );
});
