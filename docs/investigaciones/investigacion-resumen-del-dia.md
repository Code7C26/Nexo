# El resumen del día: cómo lo hace la competencia

Investigado el 28 de noviembre de 2026, antes de armar el resumen del día
(punto 10 del plan de `handoff.md`, de lo que tiene Praxia). Se leyó la ayuda
de cada uno, no la publicidad.

## Qué hace cada uno

**Square** (ayuda de Square, artículos 5072 y 7192): el "Daily Sales Summary"
llega por mail sin que haya que pedir nada más que tener prendidos los mails
de la cuenta, que configura solo el dueño.
- Sale una hora y media después del cierre del negocio (o a la 1:30 si no
  cargó su horario), y **solo si ese día hubo ventas**.
- Trae las ventas brutas y netas, los descuentos y las devoluciones, las ventas
  por categoría y por origen, y la comparación **contra el mismo día de la
  semana pasada** y del año pasado.
- El día se corta según el horario del negocio (un bar que cierra a las 3 no
  parte la noche en dos).

**Shopify POS:** no lo trae. Lo resuelve una app aparte ("Z Reports"): gratis
para un destinatario con las ventas, las devoluciones y cómo se cobró; pago
para varios destinatarios y resúmenes semanales o mensuales.

**Loyverse:** tampoco lo trae: tiene el informe de ventas y el del turno en la
pantalla, y el mail diario se arma con herramientas aparte (n8n, Make, Zapier).

**Praxia** (comercio argentino, ver `investigacion-praxia.md`): manda el
resumen del día por WhatsApp.

## Qué toma Nexo

- **Por mail**, desde la casilla de Nexo (es un mail de Nexo para el dueño, no
  del negocio a un cliente: hist. §218). Por WhatsApp lo tendría que mandar
  Nexo primero, y eso pide la API de WhatsApp Business con plantillas
  aprobadas y el costo por conversación de Meta (se decide al escalar, §40).
- **Cada admin elige la hora** (de las 12 a las 23) en Configuración ›
  Notificaciones, en vez de deducirla del horario del negocio, que Nexo no
  guarda. Apagado de partida: a nadie le llega un mail que no pidió.
- **Solo los días con movimiento** (una venta, un cobro o un gasto) y una vez
  por día, como Square.
- **Contra el mismo día de la semana pasada**, como Square. El año pasado ya
  está en el Resumen.
- Lo que trae: ventas, ticket promedio, el costo, la ganancia bruta y los
  gastos, cada uno con su porcentaje (como en el Resumen); dónde entró la
  plata por medio de cobro; lo más vendido; las entradas de socios; y para
  mañana, quién debe, lo que no tiene stock y lo de "Para revisar".
- "Mandarme el de hoy" lo manda en el momento, para ver cómo llega.
- Queda para después: el resumen de la semana o del mes, y mandarlo a otras
  personas (un socio, el contador).
