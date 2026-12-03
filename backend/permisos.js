// Tabla de clasificación de rutas por permiso: la especificación legible y
// versionada de quién puede llamar a cada endpoint. No se usa en runtime
// (server.js sigue poniendo `soloAdmin` como argumento explícito en cada
// endpoint que lo necesita, no un middleware que lea esta tabla) — esto es
// deliberado, ver el comentario largo en server.js junto a `soloAdmin`.
// Esta tabla existe para que `test/permisos.test.js` la contraste contra
// las rutas reales de server.js: si alguien agrega el endpoint #106 sin
// clasificarlo acá, o lo clasifica 'admin' pero se olvida el argumento
// `soloAdmin`, el test rompe. Es la fuente de verdad de la política, no
// una copia que se pueda desincronizar en silencio.
//
// Cinco valores posibles:
// - 'publico': sin sesión, declarado antes de `app.use('/api', autenticar)`.
// - 'ambos': requiere sesión (admin o empleado), sin `soloAdmin`.
// - 'admin': requiere sesión Y rol admin (`soloAdmin` como argumento).
// - 'caja': requiere la sesión de una compu vinculada a una caja (`soloCaja`
//   como argumento, hist. §199). Lo demás que puede hacer esa compu es la
//   lista RUTAS_DE_CAJA de server.js.
// - 'plataforma': requiere sesión de quien administra Nexo
//   (`soloPlataforma` como argumento, hist. §111). No depende del rol en
//   ningún negocio: lee datos de todos.
//
// Decisiones de negocio detrás de esta tabla (ver docs/proyecto/handoff-historico.md,
// §27 y §28): anular/restaurar, tesorería, alta/edición de
// productos y categorías, ajuste de stock, todo el circuito de compras
// (pagos incluidos) y sus devoluciones a proveedor, y las 5 vistas de
// análisis (resumen y reportes) son admin. Cobros de venta y creación de
// devoluciones de venta quedan del lado del empleado a propósito: es su
// trabajo diario. Auditoría (GET /api/auditoria) fue admin desde la Etapa A
// de multi-tenant porque valor_anterior/valor_nuevo traían costo/margen/
// ganancia sin filtrar; volvió a 'ambos' en hist. §93, con esos JSON podados
// para el empleado y sin las filas de compras, pagos y devoluciones a
// proveedor (ver el endpoint en server.js). El alta y la edición de
// los cinco catálogos (categorías de producto y de gasto, listas de precios,
// depósitos y cuentas de tesorería) también son admin; leerlos es de los dos.
// Socios (hist. §74 y §75): la recepción da de alta, suma planes, elige el
// descuento a mano, cobra y registra ingresos, que es su trabajo diario; crear
// y editar los planes y los descuentos (los precios) es admin.
// Trabajos (hist. §78): programarlos, editarlos y terminarlos es de los dos
// roles, como un presupuesto o una venta.
// Abonos (hist. §79): verlos es de los dos roles; darlos de alta y cambiarles el
// precio es admin, como los planes de socios. Cada cuota se cobra como venta.
export const RUTAS_PERMISOS = {
  'GET /api/auth/estado': 'publico',
  'POST /api/auth/login': 'publico',
  'POST /api/auth/registro': 'publico',
  // Entrar con Google (hist. §149): la ida y la vuelta, sin sesión todavía.
  'GET /api/auth/google': 'publico',
  'GET /api/auth/google/vuelta': 'publico',
  // El código al mail del alta (hist. §108): todavía no hay cuenta.
  'POST /api/auth/registro/codigo': 'publico',
  'POST /api/auth/registro/verificar': 'publico',
  'GET /api/auth/tipos-negocio': 'publico',
  'GET /api/auth/planes': 'publico',
  // "Probar sin registrarse": elegir y abrir un negocio de ejemplo.
  'GET /api/ejemplos': 'publico',
  'POST /api/ejemplos': 'publico',
  'POST /api/publico/consulta': 'publico',
  // El enlace de una invitación (hist. §104): verla y crear la cuenta desde
  // ella, sin sesión. El token prueba que el mail es de quien lo tiene.
  'POST /api/auth/invitacion': 'publico',
  'POST /api/auth/invitacion/cuenta': 'publico',
  // Recuperar la contraseña (hist. §105): quien la pide no puede entrar. El
  // enlace del mail es el que prueba que la cuenta es suya.
  'POST /api/auth/recuperar': 'publico',
  'POST /api/auth/restablecer/enlace': 'publico',
  'POST /api/auth/restablecer': 'publico',
  'GET /api/clientes': 'ambos',
  'GET /api/clientes/:id': 'ambos',
  'POST /api/clientes': 'ambos',
  'PATCH /api/clientes/:id': 'ambos',
  // Mueve ventas y cuenta corriente y borra al otro (hist. §177).
  'POST /api/clientes/:id/unir': 'admin',
  // Recordar una deuda por WhatsApp (hist. §219): cobrar es trabajo diario.
  'POST /api/clientes/:id/recordatorios': 'ambos',
  'GET /api/facturas': 'ambos',
  'GET /api/facturas/:id': 'ambos',
  'POST /api/facturas': 'ambos',
  // Factura electrónica (etapa E): reintentar el CAE o descartar un rechazo es
  // parte de facturar, como emitir; activarla y verificarla es configuración
  // del negocio.
  'POST /api/facturas/:id/autorizar': 'ambos',
  // Mandarla por mail (hist. §186): el empleado también factura.
  'POST /api/facturas/:id/mail': 'ambos',
  // El Gmail del negocio (hist. §187): conectarlo, probarlo y desconectarlo es
  // del admin; la vuelta de Google se valida sola (state firmado y la sesión
  // de quien lo pidió, todavía admin).
  'GET /api/gmail': 'admin',
  'POST /api/gmail/conectar': 'admin',
  'POST /api/gmail/prueba': 'admin',
  'POST /api/gmail/desconectar': 'admin',
  'GET /api/gmail/vuelta': 'publico',
  'DELETE /api/facturas/:id': 'ambos',
  'GET /api/factura-electronica': 'admin',
  'PUT /api/factura-electronica': 'admin',
  'POST /api/factura-electronica/verificar': 'admin',
  'DELETE /api/factura-electronica': 'admin',
  'GET /api/categorias': 'ambos',
  'POST /api/categorias': 'admin',
  'PATCH /api/categorias/:id': 'admin',
  'GET /api/listas-precios': 'ambos',
  'POST /api/listas-precios': 'admin',
  'PATCH /api/listas-precios/:id': 'admin',
  // Ofertas con vigencia (hist. §133): el mostrador las aplica, así que
  // verlas es de los dos; crearlas, editarlas y pausarlas es admin, como los
  // precios.
  // Puntos y premios (hist. §223): el mostrador lee los premios y los puntos del
  // cliente, y el canje entra con la venta; la regla, el catálogo, la página y
  // los ajustes a mano son del admin.
  'GET /api/premios': 'ambos',
  'GET /api/clientes/:id/puntos': 'ambos',
  'GET /api/puntos': 'admin',
  'PUT /api/puntos/programa': 'admin',
  'POST /api/premios': 'admin',
  'PUT /api/premios/:id': 'admin',
  'PATCH /api/premios/:id': 'admin',
  'DELETE /api/premios/:id': 'admin',
  'POST /api/clientes/:id/puntos': 'admin',
  'GET /api/ofertas': 'ambos',
  'POST /api/ofertas': 'admin',
  'PUT /api/ofertas/:id': 'admin',
  'PATCH /api/ofertas/:id': 'admin',
  'GET /api/depositos': 'ambos',
  'POST /api/depositos': 'admin',
  'PATCH /api/depositos/:id': 'admin',
  // Horarios y fichaje (hist. §196): cada persona ficha lo suyo; cargar
  // horarios, corregir fichajes y el informe son del admin.
  'GET /api/fichajes/mio': 'ambos',
  'POST /api/fichajes': 'ambos',
  'POST /api/fichajes/salida': 'ambos',
  'PATCH /api/fichajes/:id': 'admin',
  'GET /api/fichajes/informe': 'admin',
  'GET /api/horarios': 'admin',
  'PUT /api/horarios/:empleadoId': 'admin',
  // Los empleados (hist. §199): los carga el admin, con su PIN.
  'GET /api/empleados': 'admin',
  'POST /api/empleados': 'admin',
  'PATCH /api/empleados/:id': 'admin',
  // Vincular una compu a una caja y desvincularla: el admin, desde su cuenta.
  'GET /api/cajas/compus': 'admin',
  'POST /api/cajas/:id/vincular': 'admin',
  'DELETE /api/cajas/:id/vinculo': 'admin',
  'DELETE /api/cajas/esta-compu': 'admin',
  // La compu vinculada: quién atiende y fichar con el PIN.
  'GET /api/caja': 'caja',
  'POST /api/caja/atender': 'caja',
  'POST /api/caja/bloquear': 'caja',
  'POST /api/caja/fichar': 'caja',
  // Sucursales (hist. §193): verlas es de los dos (el punto de venta dice de
  // qué sucursal es cada caja); armarlas es configuración del negocio.
  'GET /api/sucursales': 'ambos',
  'POST /api/sucursales': 'admin',
  'PATCH /api/sucursales/:id': 'admin',
  'DELETE /api/sucursales/:id': 'admin',
  'GET /api/productos': 'ambos',
  'POST /api/productos': 'admin',
  'PATCH /api/productos/:id': 'admin',
  'POST /api/productos/bulk': 'admin',
  'GET /api/productos/:id/movimientos': 'ambos',
  'GET /api/productos/:id/atributos': 'ambos',
  'POST /api/productos/:id/atributos': 'admin',
  'PATCH /api/productos/:id/atributos/:atributoId': 'admin',
  'DELETE /api/productos/:id/atributos/:atributoId': 'admin',
  'POST /api/productos/:id/atributos/:atributoId/valores': 'admin',
  'DELETE /api/productos/:id/atributos/:atributoId/valores/:valorId': 'admin',
  'GET /api/productos/:id/variantes': 'ambos',
  'POST /api/productos/:id/variantes': 'admin',
  'PATCH /api/productos/:id/variantes/:varianteId': 'admin',
  'POST /api/productos/:id/sin-variantes': 'admin',
  'GET /api/productos/:id/variantes/:varianteId/movimientos': 'ambos',
  'GET /api/proveedores': 'ambos',
  'GET /api/proveedores/:id': 'ambos',
  'POST /api/proveedores': 'ambos',
  'PATCH /api/proveedores/:id': 'ambos',
  // Mueve compras y cuenta corriente y borra al otro (hist. §176).
  'POST /api/proveedores/:id/unir': 'admin',
  // La lista de precios del proveedor (18 de noviembre de 2026): son costos,
  // como las compras.
  'GET /api/proveedores/:id/precios': 'admin',
  'POST /api/proveedores/:id/lista/leer': 'admin',
  'POST /api/proveedores/:id/listas': 'admin',
  'DELETE /api/proveedores/:id/listas/:listaId': 'admin',
  'GET /api/productos/:id/precios-proveedores': 'admin',
  'GET /api/stock': 'ambos',
  'POST /api/stock/ajuste': 'admin',
  'GET /api/movimientos-stock': 'ambos',
  'GET /api/transferencias': 'ambos',
  'POST /api/transferencias': 'ambos',
  'POST /api/transferencias/:id/anular': 'admin',
  // Producción (Etapa J): producir es de los dos roles, porque quien cocina
  // suele ser el empleado (no ve costos: CLAVES_SENSIBLES). Las recetas y
  // anular, del admin, como el resto del catálogo y las anulaciones.
  'GET /api/recetas': 'ambos',
  'GET /api/recetas/:id': 'ambos',
  'POST /api/recetas': 'admin',
  'PUT /api/recetas/:id': 'admin',
  'DELETE /api/recetas/:id': 'admin',
  'GET /api/producciones': 'ambos',
  'GET /api/producciones/:id': 'ambos',
  'POST /api/producciones': 'ambos',
  'POST /api/producciones/:id/anular': 'admin',
  // Lo que se usa al vender (hist. §126): quien vende ve lo que se propone; lo
  // que lleva cada producto lo arma el admin, como la receta.
  'GET /api/componentes-venta': 'ambos',
  'GET /api/productos/:id/componentes-venta': 'ambos',
  'PUT /api/productos/:id/componentes-venta': 'admin',
  'GET /api/trabajos': 'ambos',
  'GET /api/trabajos/responsables': 'ambos',
  'GET /api/trabajos/:id': 'ambos',
  'POST /api/trabajos': 'ambos',
  'PUT /api/trabajos/:id': 'ambos',
  'PATCH /api/trabajos/:id/estado': 'ambos',
  'POST /api/trabajos/:id/terminar': 'ambos',
  'GET /api/abonos': 'ambos',
  'GET /api/abonos/:id': 'ambos',
  'POST /api/abonos': 'admin',
  'PATCH /api/abonos/:id': 'admin',
  'POST /api/abonos/:id/cobros': 'ambos',
  // Consultas (hist. §89): atender y seguir consultas es de los dos roles;
  // las etapas del embudo se editan en Configuración, que es del admin.
  'GET /api/crm/etapas': 'ambos',
  'POST /api/crm/etapas': 'admin',
  'PUT /api/crm/etapas/:id': 'admin',
  'PATCH /api/crm/etapas/orden': 'admin',
  'GET /api/crm/origenes': 'ambos',
  // Avisar un problema (handoff.md, "Orden", punto 2): cualquiera que use
  // Nexo. Escribe solo en el CRM de NEXO_NEGOCIO_VENTAS.
  'POST /api/problema': 'ambos',
  'GET /api/crm/oportunidades': 'ambos',
  'GET /api/crm/oportunidades/:id': 'ambos',
  'POST /api/crm/oportunidades': 'ambos',
  'PUT /api/crm/oportunidades/:id': 'ambos',
  'PATCH /api/crm/oportunidades/:id/etapa': 'ambos',
  'POST /api/crm/oportunidades/:id/cerrar': 'ambos',
  'POST /api/crm/oportunidades/:id/reabrir': 'ambos',
  'POST /api/crm/oportunidades/:id/cliente': 'ambos',
  'GET /api/crm/actividades': 'ambos',
  'POST /api/crm/actividades': 'ambos',
  'PATCH /api/crm/actividades/:id': 'ambos',
  'DELETE /api/crm/actividades/:id': 'ambos',
  'GET /api/crm/para-hoy': 'ambos',
  'GET /api/crm/inactivos': 'ambos',
  'GET /api/crm/reporte': 'ambos',
  'GET /api/turnos-caja': 'ambos',
  'GET /api/turnos-caja/:id': 'ambos',
  'POST /api/turnos-caja': 'ambos',
  'POST /api/turnos-caja/:id/cerrar': 'ambos',
  // El cierre del día y del mes de todas las cajas (hist. §193): es la plata
  // de todo el negocio, como Caja.
  'GET /api/cierre-caja': 'admin',
  // Lo de Praxia en el mostrador (hist. §194): cobrar a cuenta y ver el turno
  // son el trabajo diario de la caja. Anular una venta del turno también, pero
  // un empleado necesita la contraseña de un administrador (la pide la ruta).
  'POST /api/pos/cobro-a-cuenta': 'ambos',
  // El QR que no se pagó y se cobra de otra forma, la misma venta (hist. §197).
  'POST /api/pos/ventas/:id/soltar-qr': 'ambos',
  'POST /api/pos/ventas/:id/cobrar': 'ambos',
  'POST /api/pos/gastos': 'ambos',
  'GET /api/turnos-caja/:id/detalle': 'ambos',
  'POST /api/pos/ventas/:id/anular': 'ambos',
  // Los accesos rápidos los arma el cajero desde el mostrador (hist. §195).
  'PUT /api/cajas/:id/accesos': 'ambos',
  'GET /api/pos/catalogo': 'ambos',
  'POST /api/pos/ventas': 'ambos',
  'GET /api/planes-socio': 'ambos',
  'POST /api/planes-socio': 'admin',
  'PATCH /api/planes-socio/:id': 'admin',
  // Eliminar un plan que nunca hizo nadie (hist. §205).
  'DELETE /api/planes-socio/:id': 'admin',
  'GET /api/descuentos-socio': 'ambos',
  'POST /api/descuentos-socio': 'admin',
  'PATCH /api/descuentos-socio/:id': 'admin',
  'GET /api/socios': 'ambos',
  'GET /api/socios/ingresos': 'ambos',
  'GET /api/socios/cuotas': 'ambos',
  // La cuota solo el mes en que vino (hist. §240): el modo lo elige el admin;
  // marcar quién vino (o sacarlo, si nadie cobró) lo hacen los dos.
  'GET /api/socios/cobro-cuotas': 'ambos',
  'PUT /api/socios/cobro-cuotas': 'admin',
  'POST /api/socios/:id/vino': 'ambos',
  'DELETE /api/socios/:id/vino/:ventaId': 'ambos',
  // La grilla de clases (hist. §200): la ve la recepción, la arma el admin.
  'GET /api/grilla': 'ambos',
  'POST /api/actividades': 'admin',
  'PATCH /api/actividades/:id': 'admin',
  'POST /api/clases': 'admin',
  'PATCH /api/clases/:id': 'admin',
  // La asistencia por clase (hist. §226): la lista la toman la recepción y el
  // profe, y anotan quién la dio (el suplente).
  'GET /api/clases/:id/fechas/:fecha': 'ambos',
  'PUT /api/clases/:id/fechas/:fecha': 'ambos',
  'POST /api/clases/:id/fechas/:fecha/asistencias': 'ambos',
  'DELETE /api/clases/:id/fechas/:fecha/asistencias/:socioId': 'ambos',
  'GET /api/asistencia': 'ambos',
  // Grados y cinturones (hist. §230): los ven la recepción y el profe; la
  // lista y los ascensos son del admin.
  'GET /api/grados': 'ambos',
  'PUT /api/actividades/:id/grados': 'admin',
  'POST /api/grados/pasos': 'admin',
  'DELETE /api/socios/:id/grados/:pasoId': 'admin',
  // La pantalla de entrada y los avisos que le deja a la recepción (hist. §144).
  // El QR de Mercado Pago en el mostrador (hist. §145): cancelar el que no se
  // pagó. Solo las ventas que esperan un QR, no cualquier venta.
  'POST /api/pos/ventas/:id/cancelar-qr': 'ambos',
  // El QR de la venta: el de la caja o el del link (hist. §147). Armar la
  // caja en Mercado Pago es del admin.
  'POST /api/ventas/:id/qr': 'ambos',
  // El QR de "Registrar cobro" que no se pagó: se cancela su orden.
  'POST /api/ventas/:id/qr/cancelar': 'ambos',
  'POST /api/integraciones/mercadopago/caja': 'admin',
  // Las notificaciones de cada aparato (hist. §146): de cada persona.
  'GET /api/notificaciones': 'ambos',
  'POST /api/notificaciones/suscripcion': 'ambos',
  'POST /api/notificaciones/apagar': 'ambos',
  'POST /api/notificaciones/probar': 'ambos',
  // El resumen del día por mail (hist. §238): los números del Resumen.
  'GET /api/resumen-dia': 'admin',
  'PUT /api/resumen-dia': 'admin',
  'POST /api/resumen-dia/probar': 'admin',
  'POST /api/socios/entrada': 'ambos',
  'GET /api/socios/entrada/esperan': 'ambos',
  // El ingreso por clase (hist. §228): la pantalla de entrada usa la sesión
  // del negocio, de cualquier rol. Marcar a un socio como profe, del admin.
  'POST /api/socios/entrada/clases': 'ambos',
  'GET /api/socios/entrada/profes': 'ambos',
  'POST /api/socios/entrada/profe': 'ambos',
  'PUT /api/socios/:id/da-clases': 'admin',
  'GET /api/socios/:id': 'ambos',
  'POST /api/socios/cotizacion': 'ambos',
  'POST /api/socios': 'ambos',
  'PATCH /api/socios/:id': 'ambos',
  'POST /api/socios/:id/planes': 'ambos',
  'PATCH /api/socios/:id/planes/:inscripcionId': 'ambos',
  'POST /api/socios/:id/cobros': 'ambos',
  'POST /api/socios/:id/ingresos': 'ambos',
  'GET /api/ventas': 'ambos',
  'GET /api/ventas/:id': 'ambos',
  'POST /api/ventas': 'ambos',
  'PUT /api/ventas/:id': 'ambos',
  'GET /api/ventas/:id/cobros': 'ambos',
  'POST /api/ventas/:id/cobros': 'ambos',
  'POST /api/ventas/:id/facturar': 'ambos',
  'POST /api/ventas/:id/anular': 'admin',
  'POST /api/ventas/:id/envio': 'admin',
  'POST /api/ventas/:id/restaurar': 'admin',
  'GET /api/presupuestos': 'ambos',
  'GET /api/presupuestos/:id': 'ambos',
  'POST /api/presupuestos': 'ambos',
  'PUT /api/presupuestos/:id': 'ambos',
  'PATCH /api/presupuestos/:id/estado': 'ambos',
  'POST /api/presupuestos/:id/convertir': 'ambos',
  'GET /api/devoluciones': 'ambos',
  'GET /api/devoluciones/:id': 'ambos',
  'POST /api/devoluciones': 'ambos',
  'POST /api/devoluciones/:id/nota-credito': 'ambos',
  'POST /api/devoluciones/:id/anular': 'admin',
  'POST /api/devoluciones/:id/restaurar': 'admin',
  'GET /api/compras': 'admin',
  'GET /api/compras/:id': 'admin',
  'POST /api/compras': 'admin',
  'POST /api/compras/leer-comprobante': 'admin',
  'PUT /api/compras/:id': 'admin',
  'POST /api/compras/:id/confirmar': 'admin',
  'POST /api/compras/:id/anular': 'admin',
  'POST /api/compras/:id/restaurar': 'admin',
  'PATCH /api/compras/:id/estado-envio': 'admin',
  'POST /api/compras/bulk/estado-envio': 'admin',
  'GET /api/compras/:id/pagos': 'admin',
  'POST /api/compras/:id/pagos': 'admin',
  'GET /api/devoluciones-proveedor': 'admin',
  'GET /api/devoluciones-proveedor/:id': 'admin',
  'POST /api/devoluciones-proveedor': 'admin',
  'POST /api/devoluciones-proveedor/:id/nota-credito': 'admin',
  'POST /api/devoluciones-proveedor/:id/anular': 'admin',
  'POST /api/devoluciones-proveedor/:id/restaurar': 'admin',
  'GET /api/cuentas-tesoreria': 'ambos',
  'POST /api/cuentas-tesoreria': 'admin',
  'PATCH /api/cuentas-tesoreria/:id': 'admin',
  // Los medios de cobro (hist. §171): el punto de venta los ofrece a los dos
  // roles (sin comisiones ni costos, que se podan al empleado); armarlos es del
  // admin.
  'GET /api/medios-cobro': 'ambos',
  'POST /api/medios-cobro': 'admin',
  'POST /api/medios-cobro/armar': 'admin',
  'PUT /api/medios-cobro/:id': 'admin',
  'DELETE /api/medios-cobro/:id': 'admin',
  'GET /api/tesoreria': 'ambos',
  'GET /api/tesoreria/movimientos': 'ambos',
  'POST /api/tesoreria/movimientos': 'admin',
  'POST /api/tesoreria/transferencias': 'admin',
  'GET /api/categorias-gasto': 'ambos',
  'POST /api/categorias-gasto': 'admin',
  'PATCH /api/categorias-gasto/:id': 'admin',
  'GET /api/gastos': 'ambos',
  'POST /api/gastos': 'ambos',
  'PUT /api/gastos/:id': 'ambos',
  'POST /api/gastos/:id/anular': 'admin',
  'POST /api/gastos/:id/restaurar': 'admin',
  // Gastos fijos (hist. §214): verlos y cargar una vez que toca (POST
  // /api/gastos), de los dos; armarlos, saltear una vez y darlos de baja, admin.
  'GET /api/gastos-fijos': 'ambos',
  'POST /api/gastos-fijos': 'admin',
  'PUT /api/gastos-fijos/:id': 'admin',
  'POST /api/gastos-fijos/:id/saltear': 'admin',
  'POST /api/gastos-fijos/:id/baja': 'admin',
  'GET /api/cuentas-corrientes': 'ambos',
  'GET /api/resumen': 'admin',
  'GET /api/resumen/evolucion': 'admin',
  'GET /api/reportes/ventas': 'admin',
  'GET /api/reportes/compras': 'admin',
  'GET /api/reportes/iva': 'admin',
  'GET /api/reportes/stock': 'admin',
  // Las piezas nuevas del Resumen y cómo lo armó cada persona (hist. §136).
  'GET /api/reportes/tablero': 'admin',
  'GET /api/reportes/socios': 'admin',
  // La página Venta online (hist. §138).
  'GET /api/reportes/canales': 'admin',
  'GET /api/tablero': 'admin',
  'PUT /api/tablero': 'admin',
  'DELETE /api/tablero': 'admin',
  // El menú de cada persona (hist. §224): los dos roles arman el suyo.
  'GET /api/menu': 'ambos',
  'PUT /api/menu': 'ambos',
  'DELETE /api/menu': 'ambos',
  'GET /api/asistente/capacidades': 'ambos',
  'POST /api/asistente/interpretar': 'ambos',
  'POST /api/asistente/transcribir': 'ambos',
  'POST /api/asistente/:id/descartar': 'ambos',
  'POST /api/asistente/ejecutar': 'ambos',
  // WhatsApp (hist. §134): cada persona vincula su propio teléfono, con el rol
  // que tiene en el negocio (la ejecución lo vuelve a mirar).
  'GET /api/whatsapp': 'ambos',
  'POST /api/whatsapp/vincular': 'ambos',
  'DELETE /api/whatsapp/vinculo': 'ambos',
  'GET /api/auditoria': 'ambos',
  'POST /api/auth/logout': 'ambos',
  'POST /api/auth/cambiar-password': 'ambos',
  // El nombre de la cuenta (hist. §225): cada persona cambia el suyo.
  'PUT /api/auth/nombre': 'ambos',
  // El mail de la cuenta propia (hist. §102).
  'POST /api/auth/email': 'ambos',
  'POST /api/auth/email/confirmar': 'ambos',
  // Dar de baja la cuenta propia (hist. §109): es de la persona.
  'POST /api/auth/baja-cuenta': 'ambos',
  'POST /api/auth/email/reenviar': 'ambos',
  // Aceptar los términos vigentes (etapa 8b, Fase 3): de la persona.
  'POST /api/auth/terminos': 'ambos',
  // Las invitaciones que recibió la cuenta (hist. §104): son de la persona, no
  // de un negocio, y también las alcanza una sesión sin negocio.
  'GET /api/auth/invitaciones': 'ambos',
  'POST /api/auth/invitaciones/:id/aceptar': 'ambos',
  'POST /api/auth/invitaciones/:id/rechazar': 'ambos',
  'POST /api/auth/invitacion/aceptar': 'ambos',
  'GET /api/usuarios': 'admin',
  // Invitar reemplaza al alta de empleados con usuario y contraseña (hist. §104).
  'GET /api/invitaciones': 'admin',
  'POST /api/invitaciones': 'admin',
  'POST /api/invitaciones/:id/reenviar': 'admin',
  'POST /api/invitaciones/:id/cancelar': 'admin',
  'PATCH /api/usuarios/:id': 'admin',
  'POST /api/usuarios/:id/resetear-password': 'admin',
  'GET /api/negocio': 'ambos',
  'GET /api/negocio/primeros-pasos': 'admin',
  'PUT /api/negocio': 'admin',
  // El formato de las etiquetas de la balanza (hist. §132).
  'PUT /api/negocio/balanza': 'admin',
  'PUT /api/negocio/mensajes': 'admin',
  // El logo y el color del negocio (hist. §212): los cambia el admin, y el
  // logo lo ven todos los que trabajan en ese negocio (el menú, lo impreso).
  'PUT /api/negocio/marca': 'admin',
  'GET /api/negocios/:id/logo': 'ambos',
  // La foto de perfil es de cada cuenta.
  'PUT /api/auth/foto': 'ambos',
  'GET /api/auth/foto': 'ambos',
  // Descargar los datos y dar de baja el negocio (hist. §109): llevan costos
  // y borran todo.
  'GET /api/negocio/exportar': 'admin',
  'POST /api/negocio/baja': 'admin',
  'POST /api/negocio/baja/cancelar': 'admin',
  // Varios negocios por cuenta (hist. §77): ver los suyos y cambiar es de los
  // dos roles. Crear otro negocio es del admin, pero el control va adentro y no
  // como soloAdmin: una cuenta sin negocio crea el suyo (hist. §104).
  'GET /api/negocios': 'ambos',
  'POST /api/negocios': 'ambos',
  'POST /api/negocios/:id/entrar': 'ambos',
  // El panel de la plataforma (hist. §111), solo para las cuentas de
  // NEXO_ADMIN_PLATAFORMA: lee, y cambia el plan de un negocio.
  'GET /api/plataforma/resumen': 'plataforma',
  'GET /api/plataforma/cuentas': 'plataforma',
  'GET /api/plataforma/negocios': 'plataforma',
  'PUT /api/plataforma/cuentas/:id/plan': 'plataforma',
  // Tienda Nube (etapa G, CLAUDE.md §32). Lo que llega desde Tienda Nube es
  // público: la vuelta del permiso (controla la sesión y el `state` adentro) y
  // los webhooks (firmados con el secreto de la app). Conectar, publicar y
  // todo lo demás es admin: escribe en la tienda del negocio.
  'GET /api/integraciones/tiendanube/callback': 'publico',
  'POST /api/integraciones/tiendanube/webhook': 'publico',
  'POST /api/integraciones/tiendanube/privacidad/:tipo': 'publico',
  'GET /api/integraciones/tiendanube': 'admin',
  'POST /api/integraciones/tiendanube/conectar': 'admin',
  'GET /api/integraciones/tiendanube/pendiente': 'admin',
  'POST /api/integraciones/tiendanube/confirmar': 'admin',
  'PUT /api/integraciones/tiendanube': 'admin',
  'POST /api/integraciones/tiendanube/desconectar': 'admin',
  'POST /api/integraciones/tiendanube/sincronizar': 'admin',
  'POST /api/integraciones/tiendanube/historial': 'admin',
  'GET /api/integraciones/tiendanube/historial': 'admin',
  'GET /api/integraciones/tiendanube/productos': 'admin',
  'POST /api/integraciones/tiendanube/publicar': 'admin',
  'POST /api/integraciones/tiendanube/importar': 'admin',
  'POST /api/integraciones/tiendanube/pedidos/:id/reintentar': 'admin',
  'POST /api/integraciones/tiendanube/pedidos/:id/revisado': 'admin',
  // Mercado Libre (etapa G): la vuelta del permiso y los avisos llegan sin la
  // sesión de Nexo (el callback la lee él mismo; los avisos no confían en lo
  // que traen y se fijan en la API).
  'GET /api/integraciones/mercadolibre/callback': 'publico',
  'POST /api/integraciones/mercadolibre/notificaciones': 'publico',
  'GET /api/integraciones/mercadolibre': 'admin',
  'PUT /api/integraciones/mercadolibre': 'admin',
  'POST /api/integraciones/mercadolibre/conectar': 'admin',
  'POST /api/integraciones/mercadolibre/desconectar': 'admin',
  'POST /api/integraciones/mercadolibre/sincronizar': 'admin',
  'POST /api/integraciones/mercadolibre/historial': 'admin',
  'GET /api/integraciones/mercadolibre/historial': 'admin',
  'GET /api/integraciones/mercadolibre/publicaciones': 'admin',
  'POST /api/integraciones/mercadolibre/vincular': 'admin',
  'POST /api/integraciones/mercadolibre/desvincular': 'admin',
  'POST /api/integraciones/mercadolibre/pedidos/:id/reintentar': 'admin',
  'POST /api/integraciones/mercadolibre/pedidos/:id/revisado': 'admin',
  // Mercado Pago (hist. §130): conectarlo es admin; el link de pago y "Ya me
  // pagó" son de los dos roles, como cobrar una venta.
  'GET /api/integraciones/mercadopago/callback': 'publico',
  'POST /api/integraciones/mercadopago/notificaciones': 'publico',
  // Los avisos de WhatsApp (hist. §134): los manda Meta, firmados con el
  // secreto de la app; el GET es el saludo con que se da de alta el webhook.
  'GET /api/integraciones/whatsapp/webhook': 'publico',
  'POST /api/integraciones/whatsapp/webhook': 'publico',
  'GET /api/integraciones/mercadopago': 'admin',
  'PUT /api/integraciones/mercadopago': 'admin',
  'GET /api/integraciones/mercadopago/tarifas': 'admin',
  'PUT /api/integraciones/mercadopago/tarifas': 'admin',
  'DELETE /api/integraciones/mercadopago/tarifas': 'admin',
  'POST /api/integraciones/mercadopago/conectar': 'admin',
  'POST /api/integraciones/mercadopago/desconectar': 'admin',
  'POST /api/integraciones/mercadopago/sincronizar': 'admin',
  'POST /api/integraciones/mercadopago/pagos/:id/revisado': 'admin',
  'POST /api/ventas/:id/link-de-pago': 'ambos',
  'POST /api/ventas/:id/revisar-pagos': 'ambos',
  // Lo que ya tenía el negocio al empezar con Nexo (handoff 8c): stock con
  // su costo, saldos y ventas de antes. Admin, como el ajuste de stock.
  'GET /api/carga-inicial': 'admin',
  'GET /api/carga-inicial/stock': 'admin',
  'POST /api/carga-inicial/stock': 'admin',
  'POST /api/productos/:id/costo': 'admin',
  // Los planes en cuotas del producto (hist. §216).
  'PUT /api/productos/:id/planes-pago': 'admin',
  'GET /api/carga-inicial/saldos': 'admin',
  'POST /api/carga-inicial/saldos': 'admin',
  'GET /api/carga-inicial/ventas': 'admin',
  'POST /api/carga-inicial/ventas': 'admin',
  // Traer productos, clientes o proveedores desde una planilla (hist. §211).
  'POST /api/importar/:tipo': 'admin'
};
