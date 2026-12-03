-- Un cliente puede nacer de dos formas: cargado a mano desde la pantalla
-- de Clientes (con todos sus datos), o creado automáticamente al
-- registrar una venta con un nombre nuevo. En el segundo caso solo tiene
-- nombre y el resto se completa después desde su ficha: por eso todos
-- los campos de contacto son opcionales.
-- organizacion_id: segunda tabla (de ~38) en sumar la columna multi-tenant
-- del patrón piloteado en `productos` (CLAUDE.md §28), NOT NULL igual que
-- en todas las tablas de negocio salvo auditoria (ver el comentario de
-- productos).
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  email TEXT,
  telefono TEXT,
  direccion TEXT,
  documento TEXT,
  notas TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- Lista de precios y plazo de pago habituales: solo se proponen al elegir
  -- el cliente en una venta. NULL = la lista predeterminada / sin plazo
  -- definido (el porqué de cada una, en su ALTER de db/index.js).
  lista_precio_id INTEGER REFERENCES listas_precios(id),
  condicion_pago TEXT,
  -- Condición frente al IVA (CLAUDE.md §10, §33): decide la letra del
  -- comprobante. Clave de CONDICIONES_IVA_CLIENTE en server.js; NULL se trata
  -- como consumidor final.
  condicion_iva TEXT
);

-- estado solo tiene sentido para una factura SUELTA (sin venta_id): no
-- hay cobros de una venta de los que derivarlo, así que se guarda a mano.
-- Una factura que sí respalda una venta ignora esta columna en la API: su
-- estado de cobro se calcula en vivo a partir de los cobros de esa venta
-- (GET /api/ventas ya hace lo mismo), para no tener dos fuentes de verdad
-- que puedan desincronizarse.
-- condicion guarda un medio de pago (efectivo/transferencia/mercadopago),
-- no una condición de venta fiscal — el nombre de columna quedó así desde
-- el prototipo y cambiarlo obligaría a tocar todos los endpoints que ya
-- lo usan sin ganar nada real; se corrige en la UI, que lo etiqueta
-- "Medio de pago".
CREATE TABLE IF NOT EXISTS facturas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  concepto TEXT NOT NULL,
  neto REAL NOT NULL,
  condicion TEXT NOT NULL CHECK (condicion IN ('efectivo', 'transferencia', 'mercadopago')),
  estado TEXT NOT NULL CHECK (estado IN ('cobrado', 'pendiente', 'vencido')),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  -- Estructura de comprobante fiscal (CLAUDE.md §16), sin conexión real a
  -- ARCA todavía: deja la numeración lista para cuando se conecte, sin tener
  -- que volver a migrar sobre datos ya cargados. La letra la decide
  -- letraQueCorresponde() (iva.js) cuando el negocio cargó su condición.
  tipo TEXT NOT NULL DEFAULT 'factura' CHECK (tipo IN ('factura', 'nota_credito', 'nota_debito')),
  letra TEXT NOT NULL DEFAULT 'B' CHECK (letra IN ('A', 'B', 'C')),
  punto_venta INTEGER NOT NULL DEFAULT 1,
  -- Correlativo por (organizacion_id, punto_venta, tipo, letra): cada
  -- combinación tiene su propia numeración, como en la realidad. NULL en la
  -- definición de acá porque en una base nueva lo pone la aplicación al
  -- emitir, nunca un default fijo (no hay forma de que SQLite calcule "el
  -- siguiente" solo).
  numero INTEGER,
  -- organizacion_id: cuarta cabecera transaccional (de ~38 tablas) en sumar
  -- la columna multi-tenant del patrón piloteado en `productos` (CLAUDE.md
  -- §28). Cada organización es un negocio con su propio CUIT, así que la
  -- numeración de comprobantes también pasa a ser por organización (ver
  -- `idx_facturas_numeracion` en db/index.js).
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- La venta que respalda esta factura, o la devolución que respalda esta
  -- nota de crédito (CLAUDE.md §16, §17). NULL en una factura suelta. Que
  -- ninguna de las dos se facture dos veces lo garantizan índices únicos
  -- parciales de db/index.js (idx_facturas_venta_id e
  -- idx_facturas_devolucion_id): no pueden vivir acá porque en una base
  -- vieja estas columnas todavía no existen cuando corre este archivo.
  venta_id INTEGER REFERENCES ventas(id),
  devolucion_id INTEGER REFERENCES devoluciones(id),
  -- El IVA contenido en `neto`, que es el total (hist. §113): neto gravado =
  -- neto − iva. 0 si el negocio no discrimina IVA o si es anterior.
  iva REAL NOT NULL DEFAULT 0,
  -- La alícuota de una factura suelta, que no tiene renglones de donde
  -- sacarla. NULL en las demás.
  alicuota_iva TEXT,
  -- Factura electrónica (etapa E, CLAUDE.md §33). arca_estado NULL es un
  -- comprobante interno, que nunca fue a ARCA. Uno electrónico nace
  -- 'pendiente', sin número: el número lo da ARCA (el último autorizado + 1)
  -- y se guarda junto con el CAE al autorizarse. 'rechazado' no consumió
  -- número y se puede reintentar.
  arca_estado TEXT CHECK (arca_estado IN ('pendiente', 'autorizado', 'rechazado')),
  cae TEXT,
  cae_vencimiento TEXT,
  -- homologacion (CAE de prueba), produccion o simulado (NEXO_ARCA=stub).
  arca_ambiente TEXT,
  -- Lo que se le mandó y lo que contestó ARCA, en JSON: CUIT emisor, código
  -- del comprobante, documento del receptor, importes, observaciones y el
  -- número que se intentó (para reintentar sin duplicar).
  arca_datos TEXT,
  -- El último rechazo o falla, en palabras de ARCA.
  arca_error TEXT,
  -- La foto de para quién es la factura, tomada al hacerla (se cargan en el
  -- momento, precargados de la ficha del cliente): un cliente que cambia de
  -- dirección o de condición después no cambia una factura ya emitida. Es lo
  -- que se imprime y lo que se le informa a ARCA. NULL en las anteriores,
  -- que muestran los datos actuales del cliente.
  receptor_nombre TEXT,
  receptor_documento TEXT,
  receptor_condicion_iva TEXT,
  receptor_domicilio TEXT,
  -- La de quien la emite, en JSON (nombre, razón social, CUIT, domicilio,
  -- condición, ingresos brutos, inicio de actividades), por lo mismo.
  emisor_datos TEXT,
  -- Contado, cuenta corriente, tarjeta... (CONDICIONES_VENTA en server.js).
  condicion_venta TEXT,
  -- Período facturado y vencimiento del pago (AAAA-MM-DD): ARCA los pide
  -- cuando se facturan servicios.
  periodo_desde TEXT,
  periodo_hasta TEXT,
  vencimiento_pago TEXT,
  -- A quién y cuándo se mandó por mail la última vez (hist. §186). Cada envío
  -- queda además en la auditoría; esto es lo que muestra la ficha y el
  -- listado sin recorrerla. NULL = nunca se mandó desde Nexo.
  mail_enviado_a TEXT,
  mail_enviado_en TEXT
);

-- El ticket de acceso de WSAA (arca.js): ARCA da uno por certificado cada 12
-- horas y no da otro mientras ese siga vigente, así que se guarda en la base y
-- no en memoria (un reinicio del servidor lo perdería). Sin organizacion_id: es
-- del certificado (el de Nexo lo comparten todos los negocios que le
-- delegaron), y no sale en la descarga de datos de un negocio.
CREATE TABLE IF NOT EXISTS arca_tickets (
  clave TEXT PRIMARY KEY,   -- ambiente:servicio:huella del certificado
  token TEXT NOT NULL,
  sign TEXT NOT NULL,
  vence TEXT NOT NULL
);

-- Solo un nivel por ahora (sin subcategoría): CLAUDE.md §3/§4 las
-- mencionan como entidades separadas, pero con el catálogo actual un
-- segundo nivel sería estructura vacía. Agregar subcategoría después es
-- aditivo (una columna parent_id acá mismo), no obliga a rehacer nada.
--
-- organizacion_id (Etapa A, CLAUDE.md §28), igual en los cinco catálogos de
-- este archivo (categorias, listas_precios, depositos, cuentas_tesoreria,
-- categorias_gasto): cada empresa tiene los suyos, y el nombre es único
-- dentro de la empresa, no en todo Nexo. NOT NULL a diferencia del resto de
-- la Etapa A, que la sumó nullable por ALTER: estas tablas se reconstruyen
-- (ver db/index.js), y con NULL el UNIQUE no frenaría duplicados, porque
-- SQLite trata cada NULL como distinto. El texto "UNIQUE (organizacion_id,
-- nombre)" es además el marcador que usa ese rebuild para saber si ya corrió.
CREATE TABLE IF NOT EXISTS categorias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  activa INTEGER NOT NULL DEFAULT 1,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Listas de precios (CLAUDE.md §18): un mismo producto puede tener precios
-- distintos según el canal (minorista/mayorista/tarjeta). Exactamente una
-- lista por organización es la predeterminada en todo momento — es el
-- fallback cuando un producto no tiene precio cargado en la lista elegida, y
-- la que asumen clientes/ventas/presupuestos sin lista propia asignada. La
-- consistencia de "una sola marcada" la garantiza el backend (ver
-- /api/listas-precios en server.js), no un constraint de SQL: SQLite no tiene
-- forma declarativa de expresar "a lo sumo una fila con es_predeterminada =
-- 1". organizacion_id: ver el comentario de categorias.
CREATE TABLE IF NOT EXISTS listas_precios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  activa INTEGER NOT NULL DEFAULT 1,
  es_predeterminada INTEGER NOT NULL DEFAULT 0,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Depósitos (CLAUDE.md §5/§19): el stock se maneja por producto Y
-- depósito, no como un único total global. Exactamente uno por organización
-- es el predeterminado en todo momento — es el que asumen las operaciones
-- (venta/compra/devolución) sin depósito elegido a mano, mismo criterio
-- que listas_precios.es_predeterminada. La consistencia de "una sola
-- marcada" la garantiza el backend (ver /api/depositos en server.js), no
-- un constraint de SQL, por el mismo motivo que esa tabla.
-- organizacion_id: ver el comentario de categorias.
CREATE TABLE IF NOT EXISTS depositos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  direccion TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  es_predeterminado INTEGER NOT NULL DEFAULT 0,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Sucursales (hist. §193): cada local del negocio, con su depósito y sus
-- cajas. La caja (cuentas_tesoreria.sucursal_id) dice de qué sucursal es, y
-- el punto de venta vende del depósito de la sucursal de la caja del turno:
-- lo que no hay ahí no se vende ahí, aunque otra sucursal lo tenga. Un negocio
-- sin sucursales sigue como siempre (el depósito predeterminado). Un depósito
-- es de una sola sucursal; borrar la sucursal no toca su depósito ni sus cajas.
CREATE TABLE IF NOT EXISTS sucursales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  direccion TEXT,
  deposito_id INTEGER NOT NULL UNIQUE REFERENCES depositos(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- precio_costo no se edita a mano en ningún lado: lo escribe la compra al
-- proveedor (costo promedio ponderado, ver POST /api/compras). Es un valor
-- derivado de las operaciones, no un dato que alguien carga.
-- stock_minimo / stock_maximo son los umbrales para la alerta de stock:
-- por debajo del mínimo avisa "bajo", por encima del máximo avisa "alto".
-- stock_maximo nullable = ese producto no tiene alerta de exceso.
-- categoria_id es nullable a propósito, no por comodidad: un producto se
-- autocrea por nombre desde una compra (ver crearCompra en server.js) sin
-- pasar nunca por este formulario, así que un NOT NULL rompería esa alta.
-- margen_objetivo nullable = ese producto no tiene alerta de margen: sin
-- objetivo cargado no hay nada contra qué comparar. Cuando está cargado, se
-- compara contra el margen real de la lista predeterminada (precio_venta),
-- solo a modo informativo/alerta, nunca sugiere ni fuerza un precio.
-- organizacion_id es la primera columna multi-tenant del sistema (CLAUDE.md
-- §28): `productos` es la tabla piloto para probar el patrón (columna +
-- backfill + filtrado en server.js) antes de replicarlo en el resto de las
-- tablas de negocio. La referencia a `organizaciones` es hacia adelante en
-- este archivo (SQLite no valida la tabla referenciada al crear). NOT NULL
-- desde hist. §64 en las 14 tablas que la sumaron nullable por ALTER: en una
-- base existente lo aplica el rebuild de "organizacion_id NOT NULL" al final
-- de db/index.js. auditoria queda nullable a propósito (ver ahí).
-- sku es único por empresa, no en todo Nexo: si no, una empresa recibiría
-- "ya existe" por el SKU de otra (CLAUDE.md §28). Lo garantiza
-- idx_productos_org_sku en db/index.js, que no puede vivir acá por el mismo
-- motivo que idx_facturas_numeracion. NULL = sin SKU, puede repetirse.
-- idx_productos_id_org (también en db/index.js) es la clave que exige la FK
-- compuesta de producto_variantes.
CREATE TABLE IF NOT EXISTS productos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  sku TEXT,
  precio_costo REAL NOT NULL DEFAULT 0,
  precio_venta REAL NOT NULL DEFAULT 0,
  activo INTEGER NOT NULL DEFAULT 1,
  stock_minimo REAL NOT NULL DEFAULT 0,
  stock_maximo REAL,
  categoria_id INTEGER REFERENCES categorias(id),
  margen_objetivo REAL,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- Unidad en que se vende (unidad, kg, g, l, ml, m) y si es un producto con
  -- stock o un servicio sin stock (CLAUDE.md §4, §29). Los valores los valida
  -- server.js (UNIDADES, TIPOS_PRODUCTO), sin CHECK.
  unidad TEXT NOT NULL DEFAULT 'unidad',
  tipo TEXT NOT NULL DEFAULT 'producto',
  -- Qué incluye y cuánto tarda, pensados para un servicio (hist. §78). La
  -- duración es estimada, en minutos: informa, no se cobra (lo que se cobra
  -- por tiempo es la unidad 'hora').
  descripcion TEXT,
  duracion_minutos INTEGER,
  -- Alícuota de IVA con que se factura (CLAUDE.md §4, §33): clave de
  -- ALICUOTAS_IVA en server.js ('21', '10.5', 'exento'...). El precio de venta
  -- es el final, con el IVA adentro.
  alicuota_iva TEXT NOT NULL DEFAULT '21',
  -- El código de barras impreso en el envase (EAN, UPC o uno propio), aparte
  -- del SKU, que es el código interno del negocio (CLAUDE.md §4). El lector
  -- del punto de venta lo busca antes que el SKU. Único por empresa entre
  -- productos y variantes: los dos índices de db/index.js lo garantizan dentro
  -- de cada tabla, y server.js (codigoDeBarrasOcupado) entre las dos. NULL =
  -- sin código.
  codigo_barras TEXT,
  -- El PLU: el código corto del producto en la balanza, que la etiqueta trae
  -- junto con el peso o el importe (hist. §132). Único por empresa; NULL = no
  -- se pesa en una balanza con etiquetas.
  plu INTEGER,
  -- La mano de obra de un servicio (hist. §143): lo que le cuesta al negocio
  -- hacerlo, aparte de los materiales (componentes_venta). mano_obra_por es
  -- 'servicio' (un fijo por cada uno) o 'hora' (por la duración estimada, o
  -- por cada hora si se vende por hora). NULL las dos = sin mano de obra; un
  -- producto nunca la tiene. Los valores los valida server.js, sin CHECK.
  mano_obra REAL,
  mano_obra_por TEXT
);

-- Los planes en cuotas de un producto (hist. §216): "2 pagos de $65.000",
-- "3 de $50.000". Es financiación del negocio, no de una tarjeta: lo que falta
-- pagar queda en la cuenta corriente del cliente, con una cuota por mes. El de
-- un pago es el precio de siempre y no va acá. Hija de productos.
CREATE TABLE IF NOT EXISTS producto_planes_pago (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  cuotas INTEGER NOT NULL CHECK (cuotas BETWEEN 2 AND 36),
  importe_cuota REAL NOT NULL CHECK (importe_cuota > 0),
  UNIQUE (producto_id, cuotas)
);

-- Precio de un producto en una lista puntual. No todo producto tiene fila
-- acá para toda lista: si falta, el precio de esa combinación cae al
-- precio_venta del producto (que representa la lista predeterminada). El
-- índice único de abajo es la garantía real de "un producto, un precio por
-- lista" — mismo criterio que idx_facturas_numeracion.
CREATE TABLE IF NOT EXISTS producto_precios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  lista_precio_id INTEGER NOT NULL REFERENCES listas_precios(id),
  precio REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_precios_unico
  ON producto_precios(producto_id, lista_precio_id);

-- Variantes de producto (ej. Talle/Color): un producto define sus propios
-- atributos (no hay catálogo global de "Talle" compartido entre productos
-- distintos) y una variante es una combinación concreta de valores de esos
-- atributos. Ver docs/proyecto/handoff-historico.md, §30, para el razonamiento
-- completo detrás de este esquema.
CREATE TABLE IF NOT EXISTS producto_atributos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  nombre TEXT NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_atributos_unico
  ON producto_atributos(producto_id, nombre COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS producto_atributo_valores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  atributo_id INTEGER NOT NULL REFERENCES producto_atributos(id),
  valor TEXT NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_atributo_valores_unico
  ON producto_atributo_valores(atributo_id, valor COLLATE NOCASE);

-- precio_venta nullable: sin precio genérico propio, la variante cae a la
-- cadena de precio del producto padre (ver variante_precios más abajo).
-- precio_costo sigue el mismo criterio que productos.precio_costo: arranca
-- en 0 y lo escribe la compra (costo promedio ponderado por variante).
-- organizacion_id: a diferencia del resto de las tablas hijas, que heredan
-- la empresa de su fila padre, la variante tiene columna propia (hist. §64)
-- para que su SKU sea único por empresa en la base, igual que el del
-- producto (idx_producto_variantes_org_sku en db/index.js). Las consultas la
-- siguen filtrando por el JOIN a productos. La FK compuesta garantiza que
-- sea la de su producto: una variante con otra empresa no se puede guardar.
CREATE TABLE IF NOT EXISTS producto_variantes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  sku TEXT,
  precio_costo REAL NOT NULL DEFAULT 0,
  precio_venta REAL,
  activo INTEGER NOT NULL DEFAULT 1,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- El de cada talle o color, con el mismo criterio que productos.codigo_barras.
  codigo_barras TEXT,
  FOREIGN KEY (producto_id, organizacion_id) REFERENCES productos(id, organizacion_id)
);

-- Una fila por (variante, atributo, valor elegido). El índice único impide
-- que una variante tenga dos valores para el mismo atributo. No hay forma
-- declarativa en SQLite de impedir combinaciones repetidas entre variantes
-- (es un unique sobre un conjunto de filas): eso se valida en el backend
-- antes de insertar, mismo criterio que "una sola lista predeterminada".
CREATE TABLE IF NOT EXISTS producto_variante_valores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variante_id INTEGER NOT NULL REFERENCES producto_variantes(id),
  atributo_id INTEGER NOT NULL REFERENCES producto_atributos(id),
  valor_id INTEGER NOT NULL REFERENCES producto_atributo_valores(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_variante_valores_unico
  ON producto_variante_valores(variante_id, atributo_id);

-- Espejo exacto de producto_precios, a nivel variante.
CREATE TABLE IF NOT EXISTS variante_precios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variante_id INTEGER NOT NULL REFERENCES producto_variantes(id),
  lista_precio_id INTEGER NOT NULL REFERENCES listas_precios(id),
  precio REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_variante_precios_unico
  ON variante_precios(variante_id, lista_precio_id);

-- Ofertas con vigencia (hist. §133): bajan el precio de lista por un tiempo,
-- sin tocar las listas (CLAUDE.md §18). Las reglas (qué oferta gana, cuándo
-- vale) están en frontend/js/core/ofertas.js, que usan igual la pantalla y
-- server.js.
-- tipo: 'porcentaje' (valor < 100), 'monto' (pesos menos por unidad) o
--   'precio' (el precio por unidad).
-- cantidad_minima: NULL = cualquier cantidad; con un número, es una promoción
--   por cantidad ("2 kg o más"), en la unidad del producto.
-- lista_precio_id: NULL = en todas las listas.
-- alcance: 'productos' y 'categorias' tienen sus filas en oferta_alcance;
--   'todo' no tiene ninguna.
-- desde/hasta: AAAA-MM-DD en el día del negocio, los dos incluidos; hasta
--   NULL = sin fin.
-- dias_semana / dias_mes: los números separados por coma ("2,4" = martes y
--   jueves, 1 es lunes; "1,15"), que se leen en JS. NULL = todos los días.
-- activa: 0 es pausada. Una oferta no se borra: los renglones que la usaron
--   la nombran (venta_items.oferta_id).
CREATE TABLE IF NOT EXISTS ofertas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('porcentaje', 'monto', 'precio')),
  valor REAL NOT NULL CHECK (valor > 0),
  cantidad_minima REAL CHECK (cantidad_minima IS NULL OR cantidad_minima > 0),
  lista_precio_id INTEGER REFERENCES listas_precios(id),
  alcance TEXT NOT NULL CHECK (alcance IN ('productos', 'categorias', 'todo')),
  desde TEXT NOT NULL,
  hasta TEXT,
  dias_semana TEXT,
  dias_mes TEXT,
  activa INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0, 1)),
  creado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ofertas_org ON ofertas(organizacion_id, activa);

-- A qué productos o categorías toca una oferta: una fila por cada uno, con
-- uno solo de los dos. Un producto incluye todas sus variantes. Hija de
-- ofertas (hereda su empresa).
CREATE TABLE IF NOT EXISTS oferta_alcance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  oferta_id INTEGER NOT NULL REFERENCES ofertas(id),
  producto_id INTEGER REFERENCES productos(id),
  categoria_id INTEGER REFERENCES categorias(id),
  CHECK ((producto_id IS NULL) <> (categoria_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_oferta_alcance_oferta ON oferta_alcance(oferta_id);

-- Mismo criterio que clientes: un proveedor puede nacer cargado a mano
-- desde la pantalla de Proveedores, o creado automáticamente al registrar
-- una compra con un nombre nuevo. En ese segundo caso solo tiene nombre y
-- el resto se completa después desde su ficha, así que todo el contacto
-- es opcional.
-- organizacion_id: mismo patrón multi-tenant que clientes/productos
-- (CLAUDE.md §28).
CREATE TABLE IF NOT EXISTS proveedores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  email TEXT,
  telefono TEXT,
  direccion TEXT,
  documento TEXT,
  notas TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- Plazo de pago habitual: mismo criterio que clientes.condicion_pago.
  condicion_pago TEXT,
  -- Condición frente al IVA (hist. §114), mismas claves que en clientes.
  -- NULL = no se cargó: sus compras no discriminan IVA salvo que se elija A.
  condicion_iva TEXT
);

-- condicion_pago / fecha_vencimiento: el plazo pactado con el cliente y la
-- fecha en que esa deuda vence. Se guardan las dos cosas a propósito:
-- condicion_pago es lo que se acordó ("30 días") y fecha_vencimiento es su
-- resultado ya calculado sobre la fecha de esta venta puntual. Persistir la
-- fecha en vez de recalcularla al vuelo sigue el criterio de §8: el
-- vencimiento es un dato histórico de la operación, y cambiar la fecha de la
-- venta más adelante no debería mover en silencio un vencimiento ya pactado.
-- Es lo que permite que el aging de cuentas corrientes mida contra el
-- vencimiento real y no contra la fecha de la operación.
-- organizacion_id: siguiente lote del patrón multi-tenant piloteado en
-- productos/clientes/proveedores (CLAUDE.md §28), sobre la cabecera de venta.
-- venta_items no suma columna propia: se filtra vía JOIN a esta tabla.
CREATE TABLE IF NOT EXISTS ventas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('activa', 'anulada')) DEFAULT 'activa',
  condicion_pago TEXT,
  fecha_vencimiento TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- De qué depósito salió la mercadería y con qué lista se vendió (CLAUDE.md
  -- §18, §19). NULL = el predeterminado de ese momento, no un id copiado:
  -- las operaciones sin uno propio siguen al que pase a ser predeterminado.
  deposito_id INTEGER REFERENCES depositos(id),
  lista_precio_id INTEGER REFERENCES listas_precios(id),
  -- El turno de caja en el que se hizo la venta, si fue desde el punto de
  -- venta (CLAUDE.md §30). NULL en las ventas de la pantalla administrativa.
  turno_caja_id INTEGER REFERENCES turnos_caja(id),
  -- Carga inicial (handoff 8c): una venta de antes de empezar con Nexo. No
  -- mueve stock ni caja, porque el stock y la plata que se cargaron ya son
  -- los de hoy, pero cuenta en los reportes y su saldo sin cobrar es deuda.
  carga_inicial INTEGER NOT NULL DEFAULT 0,
  -- Lo que un cliente ya debía al empezar con Nexo ("saldo anterior"). Una
  -- venta así no tiene renglones: su total es este importe. Nace como venta
  -- para cobrarse y vencer con el circuito de siempre (los cobros y el aging
  -- cuelgan de una venta), y no entra en los reportes de ventas, que suman
  -- renglones. NULL en cualquier otra venta.
  saldo_inicial REAL,
  -- De qué es un saldo anterior (hist. §241): "short", "la cuota de
  -- octubre". Lo muestran Cuentas corrientes y Ventas. NULL = sin decir.
  detalle TEXT,
  -- Por dónde entró la venta (hist. §128): clave de CANALES_VENTA en
  -- server.js ('local', 'tiendanube', 'mercadolibre', 'instagram'...), sin
  -- CHECK, como el origen de una consulta. La pone sola el punto de venta
  -- ('local') y cada tienda conectada; en el alta la elige quien vende. NULL
  -- = sin indicar.
  canal TEXT,
  -- Quién la atendió en una caja vinculada (hist. §199): el empleado que puso
  -- su PIN. NULL fuera de la caja (la vendió la cuenta de la auditoría).
  empleado_id INTEGER REFERENCES empleados(id),
  -- Los puntos de la venta (hist. §223), congelados el día que se hizo, como
  -- el costo: cada cuántos pesos cobrados da un punto y cuándo vencen. Los
  -- puntos en sí no se guardan: salen de lo cobrado sin lo devuelto
  -- (core/puntos.js). NULL = no suma (sin el programa, a "Consumidor final"
  -- o de antes de Nexo); puntos_vencen NULL con regla = no vencen.
  puntos_cada REAL,
  puntos_vencen TEXT
);

CREATE TABLE IF NOT EXISTS venta_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  -- Variante concreta vendida (nullable): producto_id siempre es el
  -- producto padre, variante_id es un dato adicional. NULL = este ítem es
  -- del producto en general, sin variante (comportamiento de siempre).
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL,
  -- Foto del precio_costo del producto en el momento de la venta. No se
  -- recalcula nunca después, aunque el costo del producto cambie con
  -- compras posteriores: es lo que permite calcular márgenes históricos
  -- reales en vez de con el costo actual.
  costo_unitario_historico REAL NOT NULL DEFAULT 0,
  -- Foto de la alícuota del producto (clave de ALICUOTAS_IVA en iva.js) y el
  -- IVA incluido en cantidad × precio (hist. §113). Alícuota NULL = no se
  -- discriminó: el negocio no es inscripto, o la venta es anterior.
  alicuota_iva TEXT,
  iva REAL NOT NULL DEFAULT 0,
  -- La oferta que bajó el precio de este renglón (hist. §133) y el precio de
  -- lista de ese momento, para el tachado y el "Ahorraste". Las anota
  -- crearVenta solo si precio_unitario es el de la oferta que valía ese día;
  -- NULL las dos = sin oferta.
  oferta_id INTEGER REFERENCES ofertas(id),
  precio_lista REAL,
  -- Cuánto de costo_unitario_historico es mano de obra (hist. §143), para
  -- separarla de la mercadería en "adónde fue la plata". Ya está sumada al
  -- costo: los márgenes y el resultado la cuentan sin mirar esta columna.
  costo_mano_obra REAL NOT NULL DEFAULT 0,
  -- El descuento a mano del mostrador (hist. §175): cuánto se le bajó a cada
  -- unidad, ya restado de precio_unitario (el precio de antes es la suma de
  -- los dos). Se reparte entre los renglones según su valor, así el total, el
  -- IVA y el margen ya lo cuentan sin mirar esta columna. 0 = sin descuento.
  descuento REAL NOT NULL DEFAULT 0,
  -- En cuántas cuotas se vendió (hist. §216, producto_planes_pago): el precio
  -- del renglón es el de ese plan. NULL = el precio de siempre.
  plan_cuotas INTEGER
);

-- Las cuotas de una venta en cuotas (hist. §216, el "plan de pagos" de Odoo):
-- una fila por vencimiento, la primera el día de la venta y las demás cada
-- mes. Lo que se cobra salda de la más vieja a la más nueva, así el atraso se
-- mide por cuota (saldosPorOperacion). Una venta sin plan no tiene filas: vence
-- entera, como siempre. Hija de ventas.
CREATE TABLE IF NOT EXISTS venta_cuotas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  numero INTEGER NOT NULL CHECK (numero >= 1),
  vencimiento TEXT NOT NULL,
  importe REAL NOT NULL CHECK (importe >= 0),
  UNIQUE (venta_id, numero)
);

-- Puntos y premios (hist. §223, docs/investigaciones/investigacion-puntos.md).
-- El catálogo de premios del negocio: un porcentaje o un monto de descuento
-- sobre la venta, o un producto (o una variante) de regalo. Un premio que ya
-- se canjeó no se borra: se pausa (activo = 0).
CREATE TABLE IF NOT EXISTS premios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  nombre TEXT NOT NULL,
  puntos INTEGER NOT NULL CHECK (puntos > 0),
  tipo TEXT NOT NULL CHECK (tipo IN ('porcentaje', 'monto', 'producto')),
  -- El porcentaje o el monto; NULL en un producto.
  valor REAL,
  producto_id INTEGER REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
  creado_en TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((tipo = 'producto') = (producto_id IS NOT NULL)),
  CHECK (tipo = 'producto' OR valor > 0),
  UNIQUE (organizacion_id, nombre)
);

-- Lo que mueve los puntos de un cliente fuera de lo que ganó con sus ventas
-- (eso sale de ventas.puntos_cada): los canjes y los ajustes a mano. El saldo
-- se rearma siempre desde las ventas y estas filas, nunca de un contador.
-- - canje: puntos negativos, siempre de una venta (venta_id); con el premio y
--   lo que valió en pesos (monto), y en un producto, su renglón
--   (venta_item_id). Si la venta se anula, el canje deja de contar.
-- - ajuste: a favor o en contra, con el motivo en descripcion (pasar las
--   tarjetitas de papel, un regalo). El de a favor vence como los de una
--   venta de ese día (vence).
-- descripcion es la foto del premio o del motivo, que no cambia si después
-- se edita el premio.
CREATE TABLE IF NOT EXISTS puntos_movimientos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('canje', 'ajuste')),
  puntos INTEGER NOT NULL CHECK (puntos <> 0),
  descripcion TEXT NOT NULL,
  venta_id INTEGER REFERENCES ventas(id),
  venta_item_id INTEGER REFERENCES venta_items(id),
  premio_id INTEGER REFERENCES premios(id),
  monto REAL,
  vence TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  empleado_id INTEGER REFERENCES empleados(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (tipo <> 'canje' OR (venta_id IS NOT NULL AND puntos < 0))
);

-- Un presupuesto es una OFERTA, no una operación: no toca stock, no
-- genera cuenta corriente y no entra en el resultado (CLAUDE.md §15).
-- Recién al convertirse en venta pasa a mover todo eso.
--
-- 'vencido' NO está en este CHECK a propósito: se deriva de comparar
-- `vencimiento` con la fecha de hoy. Guardarlo como estado obligaría a
-- que alguien entre a marcarlo, y en cuanto no lo haga la lista miente.
-- Mismo criterio que el estado de cobro de las facturas y el de pago de
-- las compras, que también se calculan en vez de guardarse.
--
-- `vencimiento` es nullable: un presupuesto sin fecha nunca vence.
-- `venta_id` se completa solo al convertir, y es lo que deja el rastro
-- entre la oferta y la operación que salió de ella.
CREATE TABLE IF NOT EXISTS presupuestos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  vencimiento TEXT,
  estado TEXT NOT NULL
    CHECK (estado IN ('borrador', 'enviado', 'aceptado', 'rechazado', 'convertido'))
    DEFAULT 'borrador',
  venta_id INTEGER REFERENCES ventas(id),
  notas TEXT,
  -- organizacion_id: mismo patrón multi-tenant que facturas/ventas/compras
  -- (CLAUDE.md §28).
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- Mismo criterio que ventas.lista_precio_id.
  lista_precio_id INTEGER REFERENCES listas_precios(id)
);

-- A diferencia de venta_items, acá NO hay costo_unitario_historico: un
-- presupuesto no compromete costo. El costo se congela recién al
-- convertir, que es cuando la mercadería realmente sale — así el margen
-- de la venta es el real del momento de la entrega y no el de cuando se
-- cotizó.
CREATE TABLE IF NOT EXISTS presupuesto_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  presupuesto_id INTEGER NOT NULL REFERENCES presupuestos(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL,
  -- Igual que en venta_items (hist. §113).
  alicuota_iva TEXT,
  iva REAL NOT NULL DEFAULT 0
);

-- Una devolución revierte parte (o todo) de una venta ya confirmada:
-- CLAUDE.md §17. A diferencia de una anulación, es parcial por renglón y
-- puede convivir con cobros y facturas ya emitidas.
--
-- No lleva cliente_id: se deriva de la venta (venta_id -> ventas.cliente_id).
-- Guardarlo acá sería una segunda fuente de verdad que puede
-- desincronizarse si la venta cambiara de cliente.
--
-- cuenta_tesoreria_id es NULLABLE a propósito: si tiene cuenta, la plata
-- se devolvió en el acto (egreso de tesorería); si es NULL, la devolución
-- solo generó un crédito a favor del cliente en su cuenta corriente, para
-- descontar de una próxima venta. Es la misma idea que un renglón de
-- cobro pero para la salida, sin necesitar una tabla aparte.
-- organizacion_id: mismo patrón multi-tenant que ventas (CLAUDE.md §28); se
-- deriva de venta_id -> ventas.organizacion_id al crear la devolución.
CREATE TABLE IF NOT EXISTS devoluciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('activa', 'anulada')) DEFAULT 'activa',
  cuenta_tesoreria_id INTEGER REFERENCES cuentas_tesoreria(id),
  motivo TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- A qué depósito reingresa lo devuelto: mismo criterio que ventas.deposito_id.
  deposito_id INTEGER REFERENCES depositos(id)
);

-- venta_item_id (no producto_id solo) apunta al renglón exacto de la
-- venta: es lo que permite topar "no devolver más de lo que se vendió"
-- aunque el mismo producto aparezca en más de un renglón de esa venta.
-- precio_unitario y costo_unitario_historico se copian del renglón de la
-- venta y quedan congelados ahí: la devolución acredita al precio al que
-- se vendió, no al precio de lista del día en que se devuelve — mismo
-- criterio que venta_items.costo_unitario_historico.
-- vuelve_stock es por renglón: lo devuelto en buen estado reingresa al
-- depósito; lo que vino fallado no, y su costo queda como pérdida del
-- período en vez de sumarse de nuevo al inventario.
CREATE TABLE IF NOT EXISTS devolucion_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  devolucion_id INTEGER NOT NULL REFERENCES devoluciones(id),
  venta_item_id INTEGER NOT NULL REFERENCES venta_items(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL,
  costo_unitario_historico REAL NOT NULL DEFAULT 0,
  vuelve_stock INTEGER NOT NULL DEFAULT 1
);

-- Ciclo de vida de una compra:
--   borrador -> se arma sin efecto alguno (ni stock, ni costo, ni deuda).
--   activa   -> se efectuó el pedido: nace la deuda con el proveedor.
--   anulada  -> se revirtió (ver papelera).
-- Y en paralelo, estado_envio va 'pedido' -> 'en_camino' -> 'recibido'.
-- El stock sube recién al marcar 'recibido', que es cuando la mercadería
-- está realmente en el depósito.
-- stock_aplicado evita el doble conteo: marca si esta compra ya sumó su
-- stock. Es necesario porque las compras viejas (anteriores a esta regla)
-- sumaban stock al crearse, y si no se distinguieran volverían a sumarlo
-- al marcarlas como recibidas.
-- organizacion_id: mismo patrón multi-tenant que ventas (CLAUDE.md §28).
-- compra_items no suma columna propia: se filtra vía JOIN a esta tabla.
CREATE TABLE IF NOT EXISTS compras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('borrador', 'activa', 'anulada')) DEFAULT 'borrador',
  estado_envio TEXT NOT NULL CHECK (estado_envio IN ('pedido', 'en_camino', 'recibido')) DEFAULT 'pedido',
  costo_envio REAL NOT NULL DEFAULT 0,
  stock_aplicado INTEGER NOT NULL DEFAULT 0,
  -- Mismo par que en ventas, del lado de la deuda con el proveedor.
  condicion_pago TEXT,
  fecha_vencimiento TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- A qué depósito entra la mercadería: mismo criterio que ventas.deposito_id.
  deposito_id INTEGER REFERENCES depositos(id),
  -- El comprobante que dio el proveedor (hist. §114): letra (A, B o C) y su
  -- número, libre. Solo la A a un negocio inscripto discrimina IVA (crédito
  -- fiscal). NULL en las compras anteriores y sin comprobante.
  comprobante_letra TEXT,
  comprobante_numero TEXT,
  -- Lo que ya se le debía a este proveedor al empezar con Nexo (handoff 8c):
  -- mismo criterio que ventas.saldo_inicial. Sin renglones ni stock.
  saldo_inicial REAL
);

-- costo_real_unitario = precio_unitario + la parte del envío que le toca a
-- este ítem, prorrateada por su valor dentro de la compra (CLAUDE.md §7).
-- Es el costo que alimenta el promedio ponderado del producto, no el
-- precio_unitario pelado: si no, el envío desaparecería del costeo.
CREATE TABLE IF NOT EXISTS compra_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compra_id INTEGER NOT NULL REFERENCES compras(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL,
  costo_real_unitario REAL,
  -- Como en venta_items (hist. §114): la alícuota y el IVA contenido en
  -- cantidad × precio_unitario, que sigue siendo lo pagado. Con IVA
  -- discriminado, costo_real_unitario va sin IVA: es crédito fiscal, no costo.
  alicuota_iva TEXT,
  iva REAL NOT NULL DEFAULT 0
);

-- Lo que un proveedor llama de una forma en su factura es tal producto de
-- Nexo, y cada bulto trae tantas unidades (hist. §151): "COCA COLA 2.25 X8"
-- es "Coca-Cola 2,25 L", de a 8. Lo anota la compra cargada desde la foto de
-- la factura al guardarse, o sea con la persona confirmando, nunca la
-- lectura sola; la próxima factura de ese proveedor lo encuentra sin
-- adivinar (el mapeo explícito de §32). `clave` es el código del proveedor
-- ("cod:…") o, sin código, la descripción normalizada ("txt:…").
CREATE TABLE IF NOT EXISTS proveedor_articulos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  clave TEXT NOT NULL,
  descripcion TEXT NOT NULL,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  unidades_por_bulto REAL NOT NULL DEFAULT 1 CHECK (unidades_por_bulto > 0),
  actualizado TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (proveedor_id, clave)
);

-- Espejo de devoluciones/devolucion_items, del lado de compras: revierte
-- parte (o todo) de una compra ya recibida, devolviéndole mercadería al
-- proveedor. A diferencia de la devolución de venta, acá no existe un
-- equivalente de "vuelve_stock": la mercadería siempre SALE del depósito
-- de vuelta al proveedor, sin importar el motivo (fallada o no).
--
-- No lleva proveedor_id: se deriva de la compra (compra_id ->
-- compras.proveedor_id), mismo criterio que devoluciones con cliente_id.
--
-- cuenta_tesoreria_id es NULLABLE a propósito, igual que en devoluciones:
-- si tiene cuenta, el proveedor reintegró la plata en el acto (ingreso de
-- tesorería); si es NULL, la devolución solo generó un crédito a favor en
-- la cuenta corriente del proveedor, para descontar de la próxima compra.
--
-- nota_credito_proveedor_numero es una referencia libre (el número que te
-- dio el proveedor en su propio comprobante) — no se emite desde acá, así
-- que no tiene letra/punto_venta/numeración propia como sí tiene la nota
-- de crédito que Nexo emite a un cliente (tabla facturas).
-- organizacion_id: mismo patrón multi-tenant que compras (CLAUDE.md §28); se
-- deriva de compra_id -> compras.organizacion_id al crear la devolución.
CREATE TABLE IF NOT EXISTS devoluciones_proveedor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compra_id INTEGER NOT NULL REFERENCES compras(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('activa', 'anulada')) DEFAULT 'activa',
  cuenta_tesoreria_id INTEGER REFERENCES cuentas_tesoreria(id),
  motivo TEXT,
  nota_credito_proveedor_numero TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- De qué depósito sale lo devuelto: mismo criterio que ventas.deposito_id.
  deposito_id INTEGER REFERENCES depositos(id)
);

-- compra_item_id (no producto_id solo) apunta al renglón exacto de la
-- compra: topa "no devolver más de lo que se compró" aunque el mismo
-- producto aparezca en más de un renglón. precio_unitario y
-- costo_real_unitario se copian del renglón de la compra y quedan
-- congelados: precio_unitario es lo que se acredita en la cuenta
-- corriente del proveedor (lo que le debías por esa unidad);
-- costo_real_unitario (con el envío prorrateado) es lo que alimenta el
-- recálculo del costo promedio del producto al sacarla de stock.
CREATE TABLE IF NOT EXISTS devolucion_proveedor_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  devolucion_proveedor_id INTEGER NOT NULL REFERENCES devoluciones_proveedor(id),
  compra_item_id INTEGER NOT NULL REFERENCES compra_items(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL,
  costo_real_unitario REAL NOT NULL DEFAULT 0
);

-- Una transferencia mueve mercadería entre dos depósitos (CLAUDE.md §19).
-- Se modela como operación propia (no como dos ajustes sueltos) para que
-- sea auditable y anulable como cualquier otra: genera exactamente dos
-- movimientos de stock (salida en origen + entrada en destino) que la
-- referencian por transferencia_id, igual que una venta referencia sus
-- movimientos por venta_id. anulada revierte con el par contrario, nunca
-- borra filas — mismo criterio que el resto del sistema.
-- organizacion_id: mismo patrón multi-tenant que gastos (CLAUDE.md §28); se
-- completa en el INSERT desde req.usuario.organizacion_id, y los dos
-- depósitos de la transferencia tienen que ser de esa misma organización (lo
-- valida POST /api/transferencias).
CREATE TABLE IF NOT EXISTS transferencias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deposito_origen_id INTEGER NOT NULL REFERENCES depositos(id),
  deposito_destino_id INTEGER NOT NULL REFERENCES depositos(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('activa', 'anulada')) DEFAULT 'activa',
  nota TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- Producción básica (CLAUDE.md §29, Etapa J de §38): el módulo `produccion`.
-- Una receta dice qué materiales lleva un producto (o una variante) y cuánto
-- suele rendir. Es lo que se propone al producir, nunca lo que se descuenta
-- sin mirar: la misma cantidad de material no siempre da lo mismo. Los
-- materiales son productos comunes, comprados con las compras de siempre. Una
-- receta por producto o variante (idx_recetas_producto). No guarda costo: se
-- calcula con el de hoy de cada material. Es una plantilla, así que se puede
-- borrar: las producciones guardan lo que usaron, no la receta.
CREATE TABLE IF NOT EXISTS recetas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  rinde REAL NOT NULL CHECK (rinde > 0),
  nota TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recetas_producto ON recetas(producto_id, COALESCE(variante_id, 0));

CREATE TABLE IF NOT EXISTS receta_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receta_id INTEGER NOT NULL REFERENCES recetas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0)
);

-- Una producción: lo que salió de verdad (cantidad) y lo que se usó de verdad
-- (produccion_items), aunque no coincidan con la receta. El costo se congela
-- al producir, como el de una venta (§8): costo_total es lo usado a su costo
-- de ese momento, y costo_unitario = costo_total / cantidad es lo que entra al
-- costo promedio del producto (§7). Mueve stock con movimientos 'produccion'
-- que la referencian por produccion_id, todos en su depósito: una salida por
-- material y una entrada del producto. Anular revierte con los contrarios,
-- nunca borra filas, y el costo promedio deja de contarla.
CREATE TABLE IF NOT EXISTS producciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  deposito_id INTEGER NOT NULL REFERENCES depositos(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  costo_total REAL NOT NULL DEFAULT 0,
  costo_unitario REAL NOT NULL DEFAULT 0,
  fecha TEXT NOT NULL DEFAULT (date('now')),
  estado TEXT NOT NULL CHECK (estado IN ('activa', 'anulada')) DEFAULT 'activa',
  nota TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

CREATE TABLE IF NOT EXISTS produccion_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  produccion_id INTEGER NOT NULL REFERENCES producciones(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  costo_unitario REAL NOT NULL DEFAULT 0
);

-- Lo que se usa al vender un producto sin venderse (Etapa J, hist. §126): la
-- caja, la bolsa, el frasquito. Es lo que Nexo propone al vender; en cada venta
-- se cambia, y lo que quedó va a venta_consumos. `cantidad` es por cada unidad
-- vendida, o una sola vez por venta con `por_venta` (la bolsa: una aunque se
-- lleven seis). Es del producto entero, con todas sus variantes; el componente
-- sí puede ser una variante.
CREATE TABLE IF NOT EXISTS componentes_venta (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  componente_id INTEGER NOT NULL REFERENCES productos(id),
  componente_variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  por_venta INTEGER NOT NULL DEFAULT 0 CHECK (por_venta IN (0, 1)),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_componentes_venta
  ON componentes_venta(producto_id, componente_id, COALESCE(componente_variante_id, 0));

-- Lo que se usó de verdad en una venta (hist. §126), con el costo congelado
-- como el de venta_items (§8): entra al costo y al margen de la venta y al
-- resultado. Sale del stock con movimientos 'consumo' que la referencian por
-- venta_id. Hereda la empresa de la venta, como venta_items.
CREATE TABLE IF NOT EXISTS venta_consumos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  costo_unitario_historico REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_venta_consumos_venta ON venta_consumos(venta_id);

-- tipo 'entrada'/'salida': cantidad siempre positiva, el signo lo pone el tipo.
-- tipo 'ajuste': cantidad puede ser negativa (correccion manual de stock).
-- origen 'stock_inicial' (handoff 8c): lo que había en el depósito al empezar
-- con Nexo. Es un 'ajuste' hasta la cantidad declarada, con el costo de cada
-- unidad, y ese costo reemplaza al del stock que había en ese depósito (ver
-- recalcularCostoProducto en server.js).
-- origen 'produccion' (Etapa J): lo que mueve una producción, con
-- produccion_id. 'consumo' es lo que se gasta al vender sin venderse (la caja,
-- la bolsa, los ml de un decant): lo usa la segunda parte de la producción
-- básica, y se sumó al mismo tiempo para no rehacer la tabla dos veces.
-- deposito_id es NOT NULL: toda unidad de stock vive en algún depósito
-- físico concreto, nunca "en general" (CLAUDE.md §5/§19).
-- organizacion_id: mismo patrón multi-tenant que ventas/compras (CLAUDE.md
-- §28); se deriva de la operación que generó el movimiento (venta, compra,
-- devolución, transferencia o ajuste manual), nunca se resuelve solo acá —
-- quien llama a registrarMovimientoStock ya la tiene resuelta.
CREATE TABLE IF NOT EXISTS movimientos_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  deposito_id INTEGER NOT NULL REFERENCES depositos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
  cantidad REAL NOT NULL,
  origen TEXT NOT NULL CHECK (origen IN ('venta', 'compra', 'ajuste_manual', 'devolucion', 'devolucion_proveedor', 'transferencia', 'stock_inicial', 'produccion', 'consumo')),
  -- origen_id: deprecado, reemplazado por venta_id/compra_id (con FK real
  -- de verdad). Se conserva sin usar por compatibilidad con filas viejas;
  -- se puede eliminar en una limpieza posterior.
  origen_id INTEGER,
  venta_id INTEGER REFERENCES ventas(id),
  compra_id INTEGER REFERENCES compras(id),
  devolucion_id INTEGER REFERENCES devoluciones(id),
  devolucion_proveedor_id INTEGER REFERENCES devoluciones_proveedor(id),
  transferencia_id INTEGER REFERENCES transferencias(id),
  produccion_id INTEGER REFERENCES producciones(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  -- Costo real de la unidad que entra (con el envío ya prorrateado).
  -- Solo tiene sentido en las entradas por compra; en salidas y ajustes
  -- queda NULL.
  costo_unitario REAL,
  nota TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- El índice sobre (producto_id, deposito_id) se crea en db/index.js, no
-- acá: en una base que todavía no pasó por el rebuild de movimientos_stock
-- (ver ahí el porqué), esta tabla la crea este mismo archivo sin
-- deposito_id.
--
-- Stock total por producto, sumando todos los depósitos. Es el que usa el
-- costo promedio ponderado (el costo es del producto, no de dónde está
-- guardado físicamente) y el semáforo de stock_minimo/stock_maximo, que
-- CLAUDE.md §5 mantiene global por decisión explícita.
CREATE VIEW IF NOT EXISTS stock_actual AS
SELECT producto_id,
       SUM(CASE tipo
             WHEN 'entrada' THEN cantidad
             WHEN 'salida' THEN -cantidad
             ELSE cantidad
           END) AS cantidad
FROM movimientos_stock
GROUP BY producto_id;

-- stock_por_deposito (stock por producto Y depósito) NO vive en este
-- archivo: su cuerpo referencia movimientos_stock.deposito_id, una columna
-- que en una base existente todavía no está la primera vez que este
-- archivo corre (se agrega recién en el rebuild de db/index.js). Crearla
-- acá rompería ese primer arranque con "no such column" — mismo motivo por
-- el que saldo_tesoreria tampoco vive en este archivo. Se crea en
-- db/index.js, inmediatamente después del rebuild que agrega la columna.

-- Una "cuenta de tesorería" es dónde está la plata (caja, banco, MP). Hoy
-- se corresponde 1 a 1 con los medios de pago que ya usa el sistema
-- (facturas.condicion), así que un cobro/pago tiene una sola cuenta en
-- vez de un campo "medio_pago" separado y redundante.
-- saldo_inicial es la plata que ya había en esa cuenta antes de empezar a
-- usar Nexo. No es un movimiento (nadie la ingresó desde el sistema), así
-- que vive en la cuenta y el saldo real se calcula como
-- saldo_inicial + movimientos (ver la vista saldo_tesoreria en db/index.js).
-- organizacion_id: ver el comentario de categorias. Acá además es lo que
-- impide que dos empresas compartan la fila "Efectivo" y mezclen su saldo.
CREATE TABLE IF NOT EXISTS cuentas_tesoreria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('efectivo', 'banco', 'mercadopago', 'otro')),
  saldo_inicial REAL NOT NULL DEFAULT 0,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- De qué sucursal es la caja (hist. §193). Solo las de efectivo; NULL = de
  -- ninguna, como antes de las sucursales.
  sucursal_id INTEGER REFERENCES sucursales(id),
  -- Los accesos rápidos del mostrador de esta caja (hist. §195): JSON con las
  -- claves "producto:variante" en orden. Los arma el cajero; NULL = ninguno.
  accesos_rapidos TEXT,
  UNIQUE (organizacion_id, nombre)
);

-- Medios de cobro (hist. §171): cómo paga el cliente, aparte de dónde cae la
-- plata. El punto de venta ofrece estos, no las cuentas de tesorería: "Débito",
-- "Crédito en cuotas", "Transferencia" y "Mercado Pago" pueden ir a la misma
-- cuenta o a distintas, y cada negocio arma los suyos.
-- tipo: efectivo, debito, credito, transferencia, billetera u otro.
-- cuenta_tesoreria_id: dónde ingresa. NULL solo en efectivo, que va a la caja
-- del turno (un cobro en efectivo a otra cuenta no entraría en el arqueo); los
-- demás llevan una cuenta que no sea efectivo.
-- comision_pct: lo que se queda quien procesa el pago (el posnet, la
-- billetera). Se anota como un gasto de la venta, en esa cuenta (hist. §129).
-- dias_acreditacion: en cuántos días llega la plata a la cuenta. Hoy es un
-- dato que se muestra: el cobro entra a la cuenta en el momento.
-- activo: el punto de venta ofrece solo los activos. Uno con cobros no se borra.
CREATE TABLE IF NOT EXISTS medios_cobro (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('efectivo', 'debito', 'credito', 'transferencia', 'billetera', 'otro')),
  cuenta_tesoreria_id INTEGER REFERENCES cuentas_tesoreria(id),
  comision_pct REAL NOT NULL DEFAULT 0 CHECK (comision_pct >= 0 AND comision_pct <= 100),
  dias_acreditacion INTEGER NOT NULL DEFAULT 0 CHECK (dias_acreditacion >= 0),
  activo INTEGER NOT NULL DEFAULT 1,
  orden INTEGER NOT NULL DEFAULT 0,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Los planes de un medio de crédito: en cuántas cuotas se ofrece y cuánto le
-- cuesta al negocio ofrecerlas sin interés (costo_pct, un gasto de la venta
-- aparte de la comisión, como las cuotas de Mercado Pago, hist. §130). Hija de
-- medios_cobro. El cobro guarda las cuotas elegidas, no el plan: cambiar o
-- borrar un plan no toca lo ya cobrado.
CREATE TABLE IF NOT EXISTS medio_cobro_planes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  medio_cobro_id INTEGER NOT NULL REFERENCES medios_cobro(id),
  cuotas INTEGER NOT NULL CHECK (cuotas >= 1 AND cuotas <= 60),
  costo_pct REAL NOT NULL DEFAULT 0 CHECK (costo_pct >= 0 AND costo_pct <= 100),
  UNIQUE (medio_cobro_id, cuotas)
);

-- medio_cobro_id y cuotas: con qué medio se cobró (NULL en un cobro cargado a
-- mano desde una venta, que elige la cuenta, o que no se pudo deducir).
CREATE TABLE IF NOT EXISTS cobros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  importe REAL NOT NULL CHECK (importe > 0),
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  nota TEXT,
  medio_cobro_id INTEGER REFERENCES medios_cobro(id),
  cuotas INTEGER,
  -- El turno del mostrador en que entró (hist. §194): el de la venta, o el de
  -- un cobro a cuenta de una deuda vieja. NULL en lo cobrado fuera de la caja.
  turno_caja_id INTEGER REFERENCES turnos_caja(id),
  -- Quién lo cobró en una caja vinculada (hist. §199), como ventas.empleado_id.
  empleado_id INTEGER REFERENCES empleados(id)
);

CREATE TABLE IF NOT EXISTS pagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compra_id INTEGER NOT NULL REFERENCES compras(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  importe REAL NOT NULL CHECK (importe > 0),
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  nota TEXT
);

-- Ledger de tesorería, mismo patrón que movimientos_stock, pero con FK
-- real por columna (cobro_id/pago_id) en vez de una referencia
-- polimórfica sin integridad como el origen_id que se corrigió en
-- movimientos_stock (Etapa 4a).
-- origen dice de dónde salió el movimiento: de un cobro de venta, de un
-- pago a proveedor, de una carga manual (aporte, retiro, gasto pagado de
-- la caja) o de una transferencia entre cuentas propias.
-- transferencia_id agrupa las dos patas de una transferencia: el egreso
-- Los gastos NO son compras de mercadería (eso vive en compras): son el
-- alquiler, la luz, los sueldos, la publicidad (CLAUDE.md §14).
--
-- El tipo es lo que decide cómo pesa cada gasto en el resultado:
--   operativo -> resta del resultado del negocio.
--   inversion -> sale plata pero se convierte en algo que queda
--                (una máquina, una PC); no es gasto del período.
--   retiro    -> plata que se lleva el dueño; no es gasto del negocio,
--                es ganancia ya generada que se reparte.
-- Los tres bajan la caja; solo el operativo baja el resultado. Si se
-- mezclaran, un mes con un retiro grande figuraría como mes con pérdida.
-- organizacion_id: ver el comentario de categorias.
CREATE TABLE IF NOT EXISTS categorias_gasto (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('operativo', 'inversion', 'retiro')),
  activa INTEGER NOT NULL DEFAULT 1,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- gastos.tipo se copia de la categoría al momento de cargar el gasto y se
-- queda ahí: es la misma idea que venta_items.costo_unitario_historico.
-- Si mañana se reclasifica una categoría, los gastos ya cargados no
-- deben cambiar de naturaleza y reescribir en silencio el resultado de
-- meses ya cerrados.
-- proveedor_id es opcional: el alquiler no tiene proveedor, pero el
-- service de una máquina sí puede tenerlo.
-- organizacion_id: mismo patrón multi-tenant que ventas/compras (CLAUDE.md
-- §28); no se deriva de otra tabla porque proveedor_id es opcional y no hay
-- una cabecera obligatoria de la que copiarlo, así que se completa en el
-- INSERT desde req.usuario.organizacion_id.
CREATE TABLE IF NOT EXISTS gastos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  categoria_id INTEGER NOT NULL REFERENCES categorias_gasto(id),
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  proveedor_id INTEGER REFERENCES proveedores(id),
  fecha TEXT NOT NULL DEFAULT (date('now')),
  importe REAL NOT NULL CHECK (importe > 0),
  tipo TEXT NOT NULL CHECK (tipo IN ('operativo', 'inversion', 'retiro')),
  descripcion TEXT,
  comprobante TEXT,
  estado TEXT NOT NULL CHECK (estado IN ('activo', 'anulado')) DEFAULT 'activo',
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- La venta de la que es costo (hist. §129): la comisión de Mercado Libre o
  -- el envío que paga el negocio. Se anula y se restaura con ella, y cuenta en
  -- la ganancia de su canal. NULL = un gasto del negocio, como siempre.
  venta_id INTEGER REFERENCES ventas(id),
  -- El gasto fijo del que salió (hist. §214) y la vez que paga: la fecha en
  -- que tocaba, aunque se haya pagado otro día. El índice único de
  -- (gasto_fijo_id, periodo), en db/index.js, no deja anotar dos veces la
  -- misma vez; uno anulado la sigue ocupando (anularlo es "esa vez no").
  gasto_fijo_id INTEGER REFERENCES gastos_fijos(id),
  periodo TEXT
);

-- Gastos fijos que se repiten (hist. §214, punto 9 de investigacion-praxia.md):
-- el alquiler o la luz se cargan una vez y Nexo sabe cuándo vuelven a tocar.
-- Es la plantilla; cada vez que toca es un gasto común de la tabla gastos,
-- pagado en el momento como cualquier otro (CLAUDE.md §13, §14).
-- - desde: la primera vez. Las siguientes salen de sumarle `cada` meses o
--   semanas, siempre contando desde ahí (el 31 da el último día de los meses
--   más cortos). Cambiar cada cuánto sería otra serie: se da de baja y se
--   carga otro.
-- - modo: 'solo' lo anota Nexo el día que toca, con este importe y de esta
--   cuenta (el alquiler, como el "Programado" de QuickBooks); 'aviso' lo deja
--   para cargar, porque el importe cambia (la luz), y el importe es el de
--   referencia.
-- - tipo: el de la categoría al darlo de alta, como en gastos.
-- - fecha_baja: desde ahí no toca más. Lo ya anotado queda como estaba.
CREATE TABLE IF NOT EXISTS gastos_fijos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  categoria_id INTEGER NOT NULL REFERENCES categorias_gasto(id),
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  proveedor_id INTEGER REFERENCES proveedores(id),
  importe REAL NOT NULL CHECK (importe > 0),
  tipo TEXT NOT NULL CHECK (tipo IN ('operativo', 'inversion', 'retiro')),
  descripcion TEXT,
  cada INTEGER NOT NULL CHECK (cada >= 1),
  unidad TEXT NOT NULL CHECK (unidad IN ('mes', 'semana')),
  desde TEXT NOT NULL,
  modo TEXT NOT NULL DEFAULT 'solo' CHECK (modo IN ('solo', 'aviso')),
  estado TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'baja')),
  fecha_baja TEXT,
  fecha_alta TEXT NOT NULL DEFAULT (date('now')),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- Las veces de un gasto fijo que no se pagan ("este mes no"): no se anotan ni
-- se avisan. Hija de gastos_fijos.
CREATE TABLE IF NOT EXISTS gastos_fijos_salteados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gasto_fijo_id INTEGER NOT NULL REFERENCES gastos_fijos(id),
  periodo TEXT NOT NULL,
  UNIQUE (gasto_fijo_id, periodo)
);

-- en la cuenta que sale y el ingreso en la que entra comparten el mismo
-- valor, así se puede mostrar una contra la otra. Es plata que se mueve
-- de bolsillo, no plata que entra o sale del negocio, por eso son dos
-- movimientos y no uno.
-- organizacion_id: columna propia (CLAUDE.md §28), a diferencia de cobros/
-- pagos/movimientos_cc_*. Hay orígenes ('manual', 'transferencia') que no
-- cuelgan de ninguna venta/compra/gasto de la que derivar la organización
-- por join, así que se completa en cada INSERT desde
-- req.usuario.organizacion_id (o la organización ya resuelta de la
-- operación padre, cuando la función que inserta ya la tiene en scope).
CREATE TABLE IF NOT EXISTS movimientos_tesoreria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'egreso')),
  importe REAL NOT NULL,
  fecha TEXT NOT NULL DEFAULT (date('now')),
  cobro_id INTEGER REFERENCES cobros(id),
  pago_id INTEGER REFERENCES pagos(id),
  origen TEXT NOT NULL DEFAULT 'cobro'
    CHECK (origen IN ('cobro', 'pago', 'manual', 'transferencia', 'gasto', 'devolucion', 'devolucion_proveedor')),
  concepto TEXT,
  transferencia_id INTEGER,
  gasto_id INTEGER REFERENCES gastos(id),
  devolucion_id INTEGER REFERENCES devoluciones(id),
  devolucion_proveedor_id INTEGER REFERENCES devoluciones_proveedor(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- Turno de caja del punto de venta (CLAUDE.md §30, hist. §67). Un turno es
-- una cuenta de tesorería de tipo efectivo (el cajón) entre una apertura y un
-- cierre, ambos con arqueo: lo contado contra el saldo del sistema. Si no
-- coinciden, la diferencia se registra como movimiento manual de esa cuenta,
-- así el saldo de la caja siempre queda en lo que se contó.
-- Los movimientos del turno se delimitan por id de movimientos_tesoreria
-- (desde_movimiento_id excluido, hasta_movimiento_id incluido) y no por
-- fecha: esa tabla guarda solo la fecha, sin hora, y los id crecen siempre
-- (AUTOINCREMENT). desde se toma después del ajuste de apertura y hasta
-- antes del de cierre, así ninguno de los dos cuenta como movimiento del
-- turno.
-- esperado_* es el saldo del sistema en ese momento; contado_*, lo que se
-- contó. Un turno abierto por cuenta como máximo (idx_turnos_caja_abierto).
CREATE TABLE IF NOT EXISTS turnos_caja (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  estado TEXT NOT NULL CHECK (estado IN ('abierto', 'cerrado')) DEFAULT 'abierto',
  abierto_en TEXT NOT NULL DEFAULT (datetime('now')),
  abierto_por INTEGER NOT NULL REFERENCES usuarios(id),
  esperado_apertura REAL NOT NULL,
  contado_apertura REAL NOT NULL,
  desde_movimiento_id INTEGER NOT NULL DEFAULT 0,
  cerrado_en TEXT,
  cerrado_por INTEGER REFERENCES usuarios(id),
  esperado_cierre REAL,
  contado_cierre REAL,
  hasta_movimiento_id INTEGER,
  nota TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- En una caja vinculada (hist. §199), el empleado que la abrió y el que la
  -- cerró; abierto_por y cerrado_por son entonces la cuenta de la caja.
  abierto_empleado_id INTEGER REFERENCES empleados(id),
  cerrado_empleado_id INTEGER REFERENCES empleados(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turnos_caja_abierto
  ON turnos_caja(cuenta_tesoreria_id) WHERE estado = 'abierto';

-- El cierre en las otras cuentas (hist. §150): por cada cuenta que no es la
-- caja y tuvo cobros en el turno (el banco del posnet, Mercado Pago), lo que
-- decía Nexo y lo que decía el posnet o la app. La diferencia queda anotada y
-- no mueve el saldo: casi siempre es un cobro cargado en la cuenta equivocada.
-- Hija de turnos_caja.
CREATE TABLE IF NOT EXISTS turno_caja_arqueos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turno_caja_id INTEGER NOT NULL REFERENCES turnos_caja(id),
  cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
  esperado REAL NOT NULL,
  declarado REAL NOT NULL,
  UNIQUE (turno_caja_id, cuenta_tesoreria_id)
);

-- Cuenta corriente de cliente: el saldo se reconstruye sumando
-- movimientos, nunca es un campo editable a mano. importe con signo:
-- positivo aumenta la deuda (venta), negativo la disminuye (cobro).
CREATE TABLE IF NOT EXISTS movimientos_cc_clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('venta', 'cobro', 'ajuste')),
  importe REAL NOT NULL,
  fecha TEXT NOT NULL DEFAULT (date('now')),
  venta_id INTEGER REFERENCES ventas(id),
  cobro_id INTEGER REFERENCES cobros(id)
);

-- Cada vez que alguien le recordó una deuda a un cliente por WhatsApp (hist.
-- §219): el mensaje sale del teléfono de quien lo manda (un enlace wa.me), y
-- Nexo anota quién, cuándo, de qué y cuánto debía en ese momento, para no
-- insistir de más. El texto del mensaje no se guarda.
-- - tipo: 'por_vencer' (todavía no venció), 'vencida' o 'cuota' (la de un
--   socio, con su venta en venta_id).
-- - deuda: la que tenía al recordarle; el saldo de hoy sale de los movimientos.
CREATE TABLE IF NOT EXISTS recordatorios_deuda (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  venta_id INTEGER REFERENCES ventas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('por_vencer', 'vencida', 'cuota')),
  deuda REAL NOT NULL CHECK (deuda > 0),
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

CREATE TABLE IF NOT EXISTS movimientos_cc_proveedores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('compra', 'pago', 'ajuste')),
  importe REAL NOT NULL,
  fecha TEXT NOT NULL DEFAULT (date('now')),
  compra_id INTEGER REFERENCES compras(id),
  pago_id INTEGER REFERENCES pagos(id)
);

CREATE VIEW IF NOT EXISTS saldo_cc_clientes AS
SELECT cliente_id, SUM(importe) AS saldo
FROM movimientos_cc_clientes
GROUP BY cliente_id;

CREATE VIEW IF NOT EXISTS saldo_cc_proveedores AS
SELECT proveedor_id, SUM(importe) AS saldo
FROM movimientos_cc_proveedores
GROUP BY proveedor_id;

-- Asistente de operaciones por texto (CLAUDE.md §21). Cada mensaje que el
-- usuario escribe queda registrado junto con lo que la IA interpretó y qué
-- pasó después: interpretado (propuesto, sin ejecutar), confirmado (el
-- usuario lo aprobó y se ejecutó como operacion_tipo/operacion_id),
-- descartado (el usuario lo rechazó) o fallido (la ejecución falló pese a
-- confirmarse, ver `error`). La IA nunca escribe en ninguna otra tabla
-- directamente: esta es su única puerta de entrada, y es también el
-- registro de auditoría de esa puerta (§22).
-- organizacion_id: mismo patrón multi-tenant que ventas/compras (CLAUDE.md
-- §28); se completa en el INSERT desde req.usuario.organizacion_id, porque el
-- handler que lo escribe ya está autenticado.
CREATE TABLE IF NOT EXISTS asistente_mensajes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  texto TEXT NOT NULL,
  propuesta_json TEXT,
  estado TEXT NOT NULL CHECK (estado IN ('interpretado', 'confirmado', 'descartado', 'fallido')),
  -- 'devolucion' desde hist. §119 (rebuild en db/index.js).
  operacion_tipo TEXT CHECK (operacion_tipo IN ('venta', 'compra', 'gasto', 'devolucion')),
  operacion_id INTEGER,
  error TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- WhatsApp como canal del asistente (CLAUDE.md §36, hist. §134). El teléfono
-- de una persona, vinculado a su cuenta y a un negocio: el negocio sale de
-- acá, nunca del mensaje (CLAUDE.md §28). Se vincula desde Mi cuenta: Nexo da
-- un código de 6 números y la persona lo manda por WhatsApp al número de Nexo,
-- así queda probado que el teléfono es suyo, sin SMS.
-- estado: pendiente (esperando el código; telefono NULL) → vinculado → baja.
-- codigo_hash / codigo_vence: el código, guardado como hash (como los de
-- codigos_mail), y hasta cuándo sirve (UTC, como datetime('now')).
-- Una persona tiene un solo teléfono vinculado, y un teléfono una sola
-- persona; un código pendiente puede convivir con el vínculo de antes (el
-- que cambia de teléfono), que se da de baja cuando el nuevo se confirma.
CREATE TABLE IF NOT EXISTS whatsapp_vinculos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  telefono TEXT,
  codigo_hash TEXT,
  codigo_vence TEXT,
  estado TEXT NOT NULL CHECK (estado IN ('pendiente', 'vinculado', 'baja')),
  creado_en TEXT NOT NULL DEFAULT (datetime('now')),
  vinculado_en TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_vinculos_telefono
  ON whatsapp_vinculos(telefono) WHERE estado = 'vinculado';
CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_vinculos_usuario
  ON whatsapp_vinculos(usuario_id) WHERE estado = 'vinculado';

-- Cada mensaje que llegó por WhatsApp. wa_id es el id de Meta: Meta reintenta
-- un aviso si no le contestan a tiempo, y el UNIQUE hace que el mismo mensaje
-- no se procese dos veces. vinculo_id es NULL si el teléfono no estaba
-- vinculado; asistente_mensaje_id, la propuesta que armó (la que pueden
-- confirmar sus botones). Hija de whatsapp_vinculos (hereda su empresa).
CREATE TABLE IF NOT EXISTS whatsapp_mensajes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id TEXT NOT NULL UNIQUE,
  telefono TEXT NOT NULL,
  tipo TEXT NOT NULL,
  recibido_en TEXT NOT NULL DEFAULT (datetime('now')),
  vinculo_id INTEGER REFERENCES whatsapp_vinculos(id),
  asistente_mensaje_id INTEGER REFERENCES asistente_mensajes(id)
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_mensajes_telefono ON whatsapp_mensajes(telefono, recibido_en);

-- Auditoría central unificada (CLAUDE.md §22). Registra el ACTO del
-- operador (crear/editar/anular/...), no el efecto contable: eso ya lo
-- cubren movimientos_stock/movimientos_tesoreria/movimientos_cc_* (que
-- son libros mayores, no una bitácora) y asistente_mensajes (que ya
-- audita su propia puerta de entrada). Una venta de 3 productos escribe
-- UNA sola fila acá y tres en movimientos_stock: la granularidad es
-- distinta a propósito, no hay duplicación.
--
-- Registra "por qué vía" entró la operación (actor): operador (a mano) /
-- asistente (por la IA, ver §21) / sistema (reservado para
-- automatizaciones futuras). Desde la etapa de usuarios/login/roles,
-- usuario_id registra además "quién" fue el operador humano (columna
-- aparte, agregada por migración aditiva) — actor y usuario_id responden
-- preguntas distintas, así que ninguno reemplaza al otro: el asistente
-- sigue quedando con actor='asistente' Y usuario_id apuntando a quien
-- confirmó la operación propuesta.
--
-- entidad_id es nullable y sin FK a propósito: es la única columna del
-- proyecto que apunta a tablas distintas según el valor de `entidad`, y el
-- registro debe sobrevivir aunque la fila referida deje de existir.
--
-- organizacion_id: mismo patrón multi-tenant que ventas/compras (CLAUDE.md
-- §28), con un caso sin empresa deducible: un login_fallido con un usuario
-- que no existe no tiene a quién atribuirse, así que queda NULL a propósito
-- (mismo criterio que usuario_id arriba: NULL es honesto, inventarle una
-- empresa sería falsificar la auditoría) y por lo tanto invisible en
-- GET /api/auditoria para todas las empresas. Se completa desde
-- req.usuario.organizacion_id vía el wrapper `auditar` en server.js.
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT NOT NULL DEFAULT 'operador'
    CHECK (actor IN ('operador', 'asistente', 'sistema')),
  accion TEXT NOT NULL
    CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar',
                      'login', 'logout', 'login_fallido')),
  -- 'organizacion' cubre los datos del negocio (nombre, CUIT, dirección) que
  -- salen impresos en el membrete de todo comprobante: cambiarlos no es un
  -- ajuste cosmético, así que queda registrado como cualquier otra mutación.
  -- Estos dos CHECK tienen que quedar iguales a los del último rebuild de
  -- auditoria en db/index.js: si acá falta un valor, una base nueva dispara
  -- ese rebuild, que recrea la tabla sin organizacion_id.
  entidad TEXT NOT NULL
    CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                       'factura','cobro','pago','gasto','producto','cliente','proveedor',
                       'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario',
                       'organizacion','lista_precio','deposito','transferencia')),
  entidad_id INTEGER,
  -- Quién operó, más allá de por qué vía (actor). Nullable a propósito:
  -- las filas de antes de esta etapa no tienen a quién atribuirse, y
  -- NULL es honesto (se muestra "—"); inventarles un admin sería
  -- falsificar la auditoría. Sin FK con ON DELETE: un usuario dado de
  -- baja se marca activo=0 pero nunca se borra, así que la referencia
  -- sigue resolviendo el nombre para siempre.
  usuario_id INTEGER REFERENCES usuarios(id),
  -- JSON con solo los campos que cambiaron, no la fila entera. Ej.:
  -- {"precio_venta":1000} -> {"precio_venta":1200}. NULL en 'crear' (no
  -- hay anterior) y en 'anular' (el nuevo estado es obvio).
  valor_anterior TEXT,
  valor_nuevo TEXT,
  -- La "operación relacionada" de §22: ej. el cobro #4 apunta a venta #12.
  operacion_tipo TEXT,
  operacion_id INTEGER,
  -- Frase legible ya armada en el backend ("Venta #12 anulada, stock
  -- devuelto"): sin esto el frontend tendría que reimplementar la
  -- narración de cada uno de los ~20 casos distintos.
  detalle TEXT,
  organizacion_id INTEGER REFERENCES organizaciones(id),
  -- En una caja vinculada (hist. §199), el empleado que atendía cuando la
  -- cuenta de la caja hizo el cambio (auditar() la llena sola). En una base
  -- de antes la suma db/index.js con un ALTER, después de los rebuilds.
  empleado_id INTEGER REFERENCES empleados(id)
);

CREATE INDEX IF NOT EXISTS idx_auditoria_fecha ON auditoria(fecha DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_entidad ON auditoria(entidad, entidad_id);
-- idx_auditoria_org_fecha (la que reemplaza en la práctica a
-- idx_auditoria_fecha una vez que GET /api/auditoria filtra por
-- organizacion_id) no se crea acá sino en index.js, mismo criterio que
-- idx_facturas_numeracion: en una instalación vieja, este archivo se
-- ejecuta completo en cada arranque y organizacion_id todavía no existe en
-- esa primera pasada, así que un CREATE INDEX sobre esa columna acá
-- rompería la migración antes de que el ALTER TABLE llegue a correr.

-- Usuarios, login y roles. Nexo pasa de "un solo operador sin identidad"
-- a admin/empleado con sesión propia.
--
-- organizaciones es cada negocio de Nexo (CLAUDE.md §28): todas las tablas
-- de datos tienen organizacion_id y toda consulta filtra por el negocio de
-- la sesión. Un usuario puede trabajar en varios (usuario_organizaciones,
-- más abajo).
-- Los campos de contacto/fiscales son los datos que van en el membrete de un
-- comprobante impreso (presupuesto, factura). Viven acá y no en una tabla
-- aparte porque "la organización" YA es el negocio: una tabla paralela
-- duplicaría el concepto. Todos nullable: una instalación nueva arranca sin
-- ellos y el negocio los completa desde Configuración cuando los necesita.
-- En bases que ya existían se agregan por migración aditiva (ver db/index.js).
--
-- condicion_iva es texto libre ("Monotributo", "Responsable Inscripto") y NO
-- tiene lógica detrás: IVA está fuera de V1 (CLAUDE.md), esto es una línea
-- del membrete, no un dato que se calcule.
CREATE TABLE IF NOT EXISTS organizaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  fecha_alta TEXT NOT NULL DEFAULT (datetime('now')),
  documento TEXT,         -- CUIT
  direccion TEXT,
  telefono TEXT,
  email TEXT,
  condicion_iva TEXT,
  pie_comprobante TEXT,   -- condiciones/validez al pie del comprobante
  -- Tipo de negocio y módulos visibles (CLAUDE.md §29, PERFILES_RUBRO en
  -- server.js). NULL = comercio general / los módulos del preset del tipo.
  rubro TEXT,
  modulos TEXT,
  -- Plan de Nexo (hist. §98, PLANES en backend/planes.js) y hasta cuándo rige
  -- (AAAA-MM-DD). NULL en plan_vence es que no vence; vencido, el negocio
  -- queda en Gratis sin perder nada.
  plan TEXT NOT NULL DEFAULT 'gratis',
  plan_vence TEXT,
  -- La baja (etapa 8b, Fase 4, hist. §109): cuándo la pidió un admin (el
  -- negocio queda cerrado y se puede volver atrás) y cuándo se borraron sus
  -- datos, a los 30 días. La fila queda, sin sus datos, porque
  -- usuarios.organizacion_id la referencia.
  baja_pedida TEXT,
  baja_hecha TEXT,
  -- "Probar sin registrarse": la clave del negocio de ejemplo (NULL = un
  -- negocio de verdad) y cuándo se borra desde que alguien lo tomó (NULL =
  -- está en la reserva, sin tomar).
  ejemplo TEXT,
  ejemplo_vence TEXT,
  -- Factura electrónica (etapa E, CLAUDE.md §33): el punto de venta que el
  -- negocio dio de alta en ARCA para web services, y cuándo se verificó que
  -- Nexo puede facturar por su CUIT. Sin verificar, el negocio no emite
  -- comprobantes electrónicos.
  arca_punto_venta INTEGER,
  arca_verificado TEXT,
  -- Lo que una factura de ARCA dice de quien la emite, además de lo de
  -- arriba: la razón social (el nombre de arriba es el de fantasía), el
  -- número de ingresos brutos y la fecha de inicio de actividades (AAAA-MM-DD).
  razon_social TEXT,
  ingresos_brutos TEXT,
  inicio_actividades TEXT,
  -- Lo que contestó al final del alta (handoff 8c): 1 = el negocio ya venía
  -- funcionando y quiere cargar lo que ya tiene, 0 = arranca de cero. NULL =
  -- no se le preguntó (los negocios de antes).
  ya_funcionaba INTEGER,
  -- El formato de las etiquetas de su balanza (hist. §132), como JSON:
  -- {"prefijo":"20","plu_digitos":5,"valor":"peso","decimales":3}. Se lee
  -- en JS (frontend/js/core/balanza.js), sin funciones JSON del motor. NULL =
  -- sin balanza.
  balanza_formato TEXT,
  -- La cuenta que creó el negocio y a la que pertenece su plan (hist. §168):
  -- los negocios de un mismo propietario comparten plan. NULL = sin propietario
  -- (un negocio de ejemplo), que es su propia cuenta.
  propietario_id INTEGER REFERENCES usuarios(id),
  -- La marca del negocio (hist. §212): el color (#rrggbb, el acento de la app,
  -- la factura y la pantalla de entrada; NULL = el azul de Nexo) y el logo,
  -- como la foto de perfil de usuarios: la imagen ya achicada, su tipo y una
  -- marca que cambia con cada logo nuevo (/api/negocios/:id/logo?v=).
  color_marca TEXT,
  logo_tipo TEXT,
  logo_version TEXT,
  logo BLOB,
  -- Cómo se encuadra el logo en el cuadradito del menú (hist. §215): JSON
  -- {"zoom": 1..4, "x": -150..150, "y": -150..150}: cuánto se acerca y
  -- cuánto se corre (en % del cuadradito). NULL = entero y centrado. Lo
  -- impreso usa el logo entero.
  logo_encuadre TEXT,
  -- Los mensajes de WhatsApp armados que el negocio cambió (hist. §219), como
  -- JSON {"por_vencer": "...", "vencida": "...", "cuota": "..."}: solo los
  -- que editó. NULL o una clave que falta = el de partida
  -- (frontend/js/core/mensajes.js).
  mensajes_whatsapp TEXT,
  -- El programa de puntos (hist. §223): cada cuántos pesos cobrados se suma
  -- un punto y a cuántos meses vencen. NULL = el programa no está armado (no
  -- suma nadie); puntos_vencen_meses NULL = no vencen. Cada venta se lleva su
  -- copia (ventas.puntos_cada): cambiar esto vale para lo que se vende después.
  puntos_cada REAL,
  puntos_vencen_meses INTEGER,
  -- Cuándo el negocio contestó "¿Cómo te cobran?" (hist. §236), el primer
  -- paso de la guía: arma las cuentas adonde entra la plata y las formas de
  -- cobrar que no son efectivo. NULL = todavía no (cobra solo en efectivo).
  cobros_armados TEXT,
  -- Cuándo nace la cuota de un socio (hist. §240): 0 = sola al empezar cada
  -- período; 1 = solo el período en que vino (lo marca el dueño en Cuotas, o
  -- un ingreso o una clase), como el gimnasio que cobra el mes al que viene.
  cuota_si_viene INTEGER NOT NULL DEFAULT 0 CHECK (cuota_si_viene IN (0, 1))
);

-- nombre queda separado de usuario (el de login) porque la columna
-- Usuario de la vista Auditoría tiene que mostrar "Joaquín Tosi", no
-- "jtosi". password_hash/password_salt van en columnas propias en vez de
-- un único string con formato PHC: el proyecto no tiene parser para ese
-- formato, y dos columnas es más explícito e inspeccionable con SQL
-- directo. debe_cambiar_password se usa cuando el admin resetea la
-- contraseña de otro usuario, para forzar que la cambie en el próximo
-- login antes de dejarlo operar.
--
-- Esta tabla es solo la identidad (hist. §77): el rol y la baja son de
-- cada negocio y viven en usuario_organizaciones. organizacion_id es el
-- negocio donde se creó la cuenta y ya no decide ningún permiso; queda
-- porque sacarla pide reconstruir la tabla (es una FK). Un usuario nunca se
-- borra: auditoria.usuario_id tiene que seguir resolviendo su nombre.
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  usuario TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  debe_cambiar_password INTEGER NOT NULL DEFAULT 0 CHECK (debe_cambiar_password IN (0,1)),
  fecha_alta TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_acceso TEXT,
  -- Mail de la cuenta (hist. §102): se entra con él y es la forma de
  -- recuperarla. NULL en las cuentas anteriores a §102, que lo cargan al
  -- entrar. Se guarda en minúsculas; email_verificado es la fecha en que se
  -- tocó el enlace, y vuelve a NULL si el mail cambia. El índice único va en
  -- db/index.js, después del ALTER que suma estas columnas.
  email TEXT,
  email_verificado TEXT,
  -- Términos y edad (etapa 8b, Fase 3): qué versión de los términos aceptó
  -- (TERMINOS_VERSION de backend/legal.js), cuándo, y qué declaró sobre su
  -- edad. NULL en las cuentas de antes, que los aceptan al entrar. No se
  -- guarda la fecha de nacimiento: solo si es mayor o menor con permiso.
  terminos_version TEXT,
  terminos_aceptados TEXT,
  edad TEXT CHECK (edad IN ('mayor', 'menor_autorizado')),
  -- Cuándo la persona dio de baja su cuenta (hist. §109). La fila no se
  -- borra (la auditoría la referencia): se le sacan el nombre, el mail y la
  -- contraseña.
  baja TEXT,
  -- La cuenta de una caja (hist. §199): la compu del mostrador tiene su
  -- cuenta, no el empleado. Nace cuando el admin vincula la primera compu a
  -- esa caja, sin mail y con una contraseña al azar que nadie conoce: solo se
  -- entra con la cookie de la compu vinculada (nexo_caja). No va en
  -- usuario_organizaciones: no es una persona del negocio, no cuenta para el
  -- plan ni aparece en Usuarios. organizacion_id es su negocio.
  caja_id INTEGER REFERENCES cuentas_tesoreria(id),
  -- La foto de perfil (hist. §212): la imagen ya achicada en el navegador
  -- (cuadrada, PNG, JPEG o WebP), su tipo y una marca que cambia con cada foto
  -- nueva, para que su dirección (/api/usuarios/:id/foto?v=) se pueda guardar
  -- en caché. NULL = sin foto. Va al final de la fila: leer las otras columnas
  -- no toca la imagen.
  foto_tipo TEXT,
  foto_version TEXT,
  foto BLOB
);
-- SQLite compara texto case-sensitive por default: sin este índice sobre
-- LOWER(usuario), "Admin" y "admin" podrían coexistir como dos cuentas
-- distintas.
CREATE UNIQUE INDEX IF NOT EXISTS idx_usuarios_usuario ON usuarios(LOWER(usuario));

-- Enlaces de un solo uso que se mandan por mail (hist. §102): verificar el
-- mail y, desde la Fase 2, recuperar la contraseña. Se guarda solo el
-- SHA-256 del token: quien lea la base no puede usar un enlace vigente.
-- email es a qué mail se mandó: un enlace de verificación deja de servir si
-- la cuenta cambió de mail. Es de la cuenta, no de un negocio, por eso no
-- lleva organizacion_id (igual que sesiones). Las horas van en UTC, como
-- sesiones.expira: no son fechas de una operación.
CREATE TABLE IF NOT EXISTS tokens_cuenta (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('verificar_email','recuperar')),
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  vence TEXT NOT NULL,
  usado TEXT
);
CREATE INDEX IF NOT EXISTS idx_tokens_cuenta_usuario ON tokens_cuenta(usuario_id, tipo);

-- Códigos de 6 números que se mandan por mail para probar que el mail es de
-- quien lo escribió ANTES de usarlo (hist. §108): al crear una cuenta
-- (usuario_id NULL: todavía no existe) y al cambiar el mail de una cuenta
-- (con usuario_id; el mail nuevo se guarda recién al confirmar). Vale solo el
-- último código sin confirmar de cada mail (o cuenta) y propósito, 15 minutos
-- y 5 intentos. Al acertar el del alta se entrega un comprobante
-- (comprobante_hash, SHA-256 como tokens_cuenta) que POST /api/auth/registro
-- gasta al crear la cuenta; `vence` pasa a ser el del comprobante. Es de la
-- persona y no de un negocio, por eso no lleva organizacion_id. Horas en UTC.
CREATE TABLE IF NOT EXISTS codigos_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposito TEXT NOT NULL CHECK (proposito IN ('registro','cambiar_email')),
  usuario_id INTEGER REFERENCES usuarios(id),
  email TEXT NOT NULL,
  codigo_hash TEXT NOT NULL,
  intentos INTEGER NOT NULL DEFAULT 0,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  vence TEXT NOT NULL,
  confirmado TEXT,
  comprobante_hash TEXT UNIQUE,
  usado TEXT
);
CREATE INDEX IF NOT EXISTS idx_codigos_mail_email ON codigos_mail(email, proposito);
CREATE INDEX IF NOT EXISTS idx_codigos_mail_usuario ON codigos_mail(usuario_id, proposito);

-- En qué negocios trabaja cada usuario, y con qué rol en cada uno (CLAUDE.md
-- §28, hist. §77): un dueño con un comercio y un gimnasio entra con un solo
-- usuario y cambia de negocio. activo es la baja en ESE negocio, nunca
-- DELETE: dar de baja a alguien en A no le toca el acceso a B.
-- ultimo_acceso es el de este negocio: el login entra al último que se usó.
CREATE TABLE IF NOT EXISTS usuario_organizaciones (
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  rol TEXT NOT NULL DEFAULT 'empleado' CHECK (rol IN ('admin','empleado')),
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
  fecha_alta TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_acceso TEXT,
  -- Cómo armó esta persona su Resumen en este negocio (hist. §136): JSON con
  -- el orden de las piezas, las ocultas y contra qué compara. NULL = el del
  -- tipo de negocio (tableroDelPreset en perfiles.js).
  tablero TEXT,
  -- Cómo armó esta persona el menú en este negocio (hist. §224): JSON con las
  -- secciones de arriba de todo, en orden, y las escondidas. NULL = el de
  -- siempre (frontend/js/core/menu.js).
  menu TEXT,
  -- El resumen del día por mail (hist. §238): a qué hora le llega a esta
  -- persona (12 a 23, en la zona del negocio; NULL = no lo pidió) y el último
  -- día que salió, para mandarlo una vez por día.
  resumen_hora INTEGER CHECK (resumen_hora IS NULL OR resumen_hora BETWEEN 12 AND 23),
  resumen_enviado TEXT,
  PRIMARY KEY (usuario_id, organizacion_id)
);
CREATE INDEX IF NOT EXISTS idx_usuario_organizaciones_org ON usuario_organizaciones(organizacion_id);

-- Los empleados (hist. §199, decisión del usuario del 17 de noviembre): la
-- gente del negocio, con o sin cuenta de Nexo. El cajero no tiene cuenta: lo
-- carga el dueño con su nombre y un PIN, y en la caja vinculada se identifica
-- con él para atender, fichar y quedar en cada venta. Quien tiene cuenta (el
-- encargado, el dueño que también atiende) lleva usuario_id y ficha también
-- desde su cuenta. pin_hash/pin_salt con scrypt, como las contraseñas; NULL =
-- sin PIN (no atiende en la caja). sucursal_id: dónde trabaja (NULL = en
-- todas); la caja muestra los de su sucursal. encargado: autoriza anular en
-- el mostrador con su PIN. Nunca se borra (la auditoría lo nombra): activo = 0.
CREATE TABLE IF NOT EXISTS empleados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  nombre TEXT NOT NULL,
  pin_hash TEXT,
  pin_salt TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  sucursal_id INTEGER REFERENCES sucursales(id),
  encargado INTEGER NOT NULL DEFAULT 0 CHECK (encargado IN (0, 1)),
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
  alta TEXT NOT NULL DEFAULT (datetime('now')),
  -- El profe que también es alumno, o el alumno que da clases (hist. §228):
  -- la misma persona, socio y empleado. Al entrar con su DNI puede anotarse
  -- como el que da la clase. NULL = no es socio.
  socio_id INTEGER REFERENCES socios(id)
);
-- (Un socio es un solo empleado: idx_empleados_socio, en db/index.js después
-- de sumar la columna.)
-- Una cuenta es un solo empleado en cada negocio, y dos activos no se llaman
-- igual: en la caja se elige por el nombre.
CREATE UNIQUE INDEX IF NOT EXISTS idx_empleados_cuenta ON empleados(organizacion_id, usuario_id) WHERE usuario_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_empleados_nombre ON empleados(organizacion_id, LOWER(nombre)) WHERE activo = 1;

-- Horarios y fichaje (hist. §196, de Praxia): el horario planificado de cada
-- empleado, por día de la semana (0 = lunes), en la hora del negocio
-- ("09:00"); un día puede tener varias franjas (de corrido o cortado). No
-- cruza la medianoche: hasta > desde. Desde hist. §199 son del empleado, no de
-- la cuenta (el rearmado de las dos tablas está en db/index.js).
CREATE TABLE IF NOT EXISTS horarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empleado_id INTEGER NOT NULL REFERENCES empleados(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  dia_semana INTEGER NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
  desde TEXT NOT NULL,
  hasta TEXT NOT NULL,
  CHECK (hasta > desde)
);

-- La entrada y la salida reales, en UTC (datetime(now)), como la auditoría.
-- Una sola abierta (sin salida) por empleado: idx_fichajes_empleado_abierto,
-- en db/index.js (después del rearmado). corregido_por: el admin que la
-- cambió a mano (se olvidó de fichar), con el detalle en la auditoría.
CREATE TABLE IF NOT EXISTS fichajes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empleado_id INTEGER NOT NULL REFERENCES empleados(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  entrada TEXT NOT NULL,
  salida TEXT,
  corregido_por INTEGER REFERENCES usuarios(id),
  CHECK (salida IS NULL OR salida > entrada)
);

-- En qué sucursales trabaja cada persona (hist. §193). Sin ninguna, en todas,
-- como antes. Con alguna, solo abre las cajas de esas sucursales.
CREATE TABLE IF NOT EXISTS usuario_sucursales (
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  PRIMARY KEY (usuario_id, sucursal_id)
);

-- Invitaciones a trabajar en un negocio (hist. §104,
-- docs/investigaciones/investigacion-login-legal.md §5): el admin ya no crea empleados con
-- usuario y contraseña, invita a un mail con un rol. Aceptar suma la fila de
-- usuario_organizaciones. La ve en Nexo la cuenta que confirmó ese mail; el
-- enlace del mail (token_hash, SHA-256 como tokens_cuenta) sirve además para
-- crear la cuenta si no tiene, y prueba que el mail es suyo.
-- Una sola pendiente por negocio y mail: volver a invitar la reenvía. Vence a
-- los 14 días de `enviada` (la última vez que se mandó), calculado al leerla
-- y sin estado guardado, como el "vencido" de los presupuestos. usuario_id es
-- quién la aceptó o la rechazó.
CREATE TABLE IF NOT EXISTS invitaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  email TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'empleado' CHECK (rol IN ('admin','empleado')),
  token_hash TEXT NOT NULL UNIQUE,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aceptada','rechazada','cancelada')),
  invitado_por INTEGER NOT NULL REFERENCES usuarios(id),
  creada TEXT NOT NULL DEFAULT (datetime('now')),
  enviada TEXT NOT NULL DEFAULT (datetime('now')),
  respondida TEXT,
  usuario_id INTEGER REFERENCES usuarios(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invitaciones_pendiente ON invitaciones(organizacion_id, email) WHERE estado = 'pendiente';
CREATE INDEX IF NOT EXISTS idx_invitaciones_email ON invitaciones(email, estado);

-- Tabla de sesiones en vez de un token firmado (JWT). Con JWT, dar de
-- baja a un empleado no lo echa del sistema hasta que el token expire
-- por su cuenta. Con esta tabla, DELETE FROM sesiones WHERE usuario_id=?
-- lo saca en el próximo request — en un sistema que maneja plata y
-- audita todo, eso no es negociable. También evita elegir un algoritmo
-- de firma y gestionar un secreto. Las sesiones sobreviven al reinicio
-- del proceso porque están en disco, que es lo correcto con `--watch`.
--
-- organizacion_id es el negocio en el que está trabajando esa sesión (hist.
-- §77): de acá sale req.usuario.organizacion_id. Es nullable porque en las
-- bases viejas la suma un ALTER; el código siempre la carga, y una sesión
-- sin negocio no pasa el JOIN de sesionValida().
--
-- empleado_id (hist. §199): en la sesión de una caja vinculada, quién está
-- atendiendo (puso su PIN). NULL = la caja está bloqueada ("¿quién
-- atiende?"). Las sesiones de las personas no lo usan.
CREATE TABLE IF NOT EXISTS sesiones (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  creada TEXT NOT NULL DEFAULT (datetime('now')),
  expira TEXT NOT NULL,
  organizacion_id INTEGER REFERENCES organizaciones(id),
  empleado_id INTEGER REFERENCES empleados(id)
);
CREATE INDEX IF NOT EXISTS idx_sesiones_usuario ON sesiones(usuario_id);

-- Las notificaciones de cada aparato (Web Push, hist. §146): la dirección del
-- servicio de push que dio el navegador y sus dos claves. Es de una persona y
-- cuelga de la sesión con que se prendió: al cerrar sesión (o vencer) se va,
-- y el aparato no recibe avisos de una cuenta que ya no está ahí. Le llegan
-- los avisos de todos los negocios donde la persona sigue activa.
CREATE TABLE IF NOT EXISTS suscripciones_push (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  sesion_token TEXT NOT NULL REFERENCES sesiones(token) ON DELETE CASCADE,
  creada TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_suscripciones_push_usuario ON suscripciones_push(usuario_id);

-- Lo que la instalación genera una vez y guarda (hist. §146): hoy, el par de
-- claves VAPID de las notificaciones, que no puede cambiar sin dejar mudos a
-- todos los aparatos. No es de ningún negocio.
CREATE TABLE IF NOT EXISTS ajustes_servidor (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

-- Socios, planes, descuentos y cuotas (CLAUDE.md §29, hist. §74 y §75): un
-- módulo que cualquier negocio puede prender y que el gimnasio trae prendido.
-- No es un circuito de datos propio: el socio es un cliente, el plan es un
-- servicio del catálogo y cada cuota es una venta de ese servicio, cobrada
-- como cualquier venta. Estas tablas guardan solo lo que el resto del sistema
-- no tiene: los precios por duración, los descuentos, qué planes hace cada
-- socio, qué período cubre cada cuota y quién entró.
--
-- planes_socio: la actividad o el pase (musculación, funcional, pase libre).
-- Su nombre y si se ofrece son los del producto; el precio, el de cada
-- duración (planes_socio_opciones).
CREATE TABLE IF NOT EXISTS planes_socio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL UNIQUE REFERENCES productos(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);

-- Cada duración de un plan con su precio: mensual, de dos meses, anual o la
-- cantidad de meses que se quiera (la valida server.js, sin CHECK). Una por
-- cantidad de meses: la que se saca del plan se pausa (activo 0) y no se
-- borra, porque puede tener socios y cuotas. Hija de planes_socio.
CREATE TABLE IF NOT EXISTS planes_socio_opciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES planes_socio(id),
  meses INTEGER NOT NULL,
  precio REAL NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  UNIQUE (plan_id, meses)
);

-- Un descuento en porcentaje que baja el precio de cada cuota al generarla.
-- aplica (sin CHECK, lo valida server.js) dice cuándo: 'combo', si el socio
-- tiene todos los planes de descuento_socio_planes; 'cantidad', si tiene
-- minimo_planes o más; 'manual', si se le eligió en su ficha (familiar,
-- estudiante). Si le tocan varios, se aplica el mayor, nunca la suma.
CREATE TABLE IF NOT EXISTS descuentos_socio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  porcentaje REAL NOT NULL,
  aplica TEXT NOT NULL,
  minimo_planes INTEGER,
  -- Un combo con precio fijo por mes (hist. §203): el total de sus planes que
  -- bajan, sea cual sea su precio de lista. NULL = baja `porcentaje`. Con
  -- precio, porcentaje guarda el de cuando se cargó (para mostrarlo); el que
  -- se aplica lo calcula server.js con los precios de hoy.
  precio_combo REAL,
  activo INTEGER NOT NULL DEFAULT 1,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Los planes de un combo. Hija de descuentos_socio. rol (hist. §203): 'baja'
-- = el socio tiene que tenerlo y le baja el precio; 'alguno' = alcanza con
-- tener uno de estos y no bajan ("el funcional a mitad de precio si hacés
-- alguna marcial": Funcional baja, las marciales son 'alguno').
CREATE TABLE IF NOT EXISTS descuento_socio_planes (
  descuento_id INTEGER NOT NULL REFERENCES descuentos_socio(id),
  plan_id INTEGER NOT NULL REFERENCES planes_socio(id),
  rol TEXT NOT NULL DEFAULT 'baja' CHECK (rol IN ('baja', 'alguno')),
  PRIMARY KEY (descuento_id, plan_id)
);

-- numero: el número de socio, correlativo por empresa (el que se tipea en la
-- recepción). Lo calcula server.js en la misma transacción del alta, y el
-- UNIQUE es la garantía. descuento_id: su descuento a mano, si tiene.
CREATE TABLE IF NOT EXISTS socios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL UNIQUE REFERENCES clientes(id),
  numero INTEGER NOT NULL,
  fecha_alta TEXT NOT NULL,
  descuento_id INTEGER REFERENCES descuentos_socio(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, numero)
);

-- Cada plan que hace un socio, con su duración: puede tener varios a la vez,
-- y cada uno lleva su ciclo y sus cuotas. Un socio de baja es uno sin ningún
-- plan activo. Hija de socios.
-- plan_id repite el plan de opcion_id a propósito: es lo que deja tener un
-- índice único de "un mismo plan activo una sola vez por socio". server.js
-- escribe siempre los dos juntos.
-- fecha_alta: desde cuándo hace ese plan. Las cuotas vencen ese mismo día de
-- cada período (decisión del usuario, 19 de octubre de 2026).
-- ciclo_desde: desde dónde se cuentan los períodos: la fecha de alta, o la de
-- la reactivación después de una baja.
-- cobrar_desde: el primer período que se cobra es el que contiene esta fecha.
-- En un alta de hoy es la misma; en un alta cargada hacia atrás (un socio que
-- ya venía) es el día en que se lo cargó, así Nexo no le inventa meses de
-- deuda de antes de estar en el sistema.
CREATE TABLE IF NOT EXISTS inscripciones_socio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  socio_id INTEGER NOT NULL REFERENCES socios(id),
  plan_id INTEGER NOT NULL REFERENCES planes_socio(id),
  opcion_id INTEGER NOT NULL REFERENCES planes_socio_opciones(id),
  fecha_alta TEXT NOT NULL,
  ciclo_desde TEXT NOT NULL,
  cobrar_desde TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa', 'baja')),
  fecha_baja TEXT,
  -- Un socio que ya venía y se carga con su próxima cuota (hist. §227): lo
  -- pagó antes de Nexo hasta el día anterior. No es una venta (no se sabe
  -- cuándo ni cuánto se cobró): solo deja el período cubierto, y el ciclo
  -- arranca en esa próxima cuota. NULL = todo lo cubierto sale de sus cuotas.
  pagado_antes_hasta TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inscripciones_socio_activa
  ON inscripciones_socio(socio_id, plan_id) WHERE estado = 'activa';

-- Una fila por período de un plan: [desde, hasta] y la venta que lo cobra.
-- Las arma server.js cada vez que mira a un socio, sin cron: el UNIQUE de
-- (inscripcion_id, desde) es lo que impide cobrar dos veces el mismo período.
-- Los planes de un socio que empiezan el mismo día van en una sola venta, un
-- renglón por plan (hist. §208): un cobro por socio y por período, como en los
-- sistemas de gimnasios. Por eso venta_id no es UNIQUE.
-- precio_lista, descuento_pct y descuento_id son la foto del momento (como el
-- costo histórico de una venta, CLAUDE.md §8): cambiar el precio o el
-- descuento después no reescribe lo que ya se generó. Una cuota cuya venta se
-- anula queda bonificada: el período está cubierto y no se vuelve a generar.
-- Hija de inscripciones_socio.
CREATE TABLE IF NOT EXISTS cuotas_socio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inscripcion_id INTEGER NOT NULL REFERENCES inscripciones_socio(id),
  opcion_id INTEGER NOT NULL REFERENCES planes_socio_opciones(id),
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  desde TEXT NOT NULL,
  hasta TEXT NOT NULL,
  meses INTEGER NOT NULL,
  precio_lista REAL NOT NULL,
  descuento_pct REAL NOT NULL DEFAULT 0,
  descuento_id INTEGER REFERENCES descuentos_socio(id),
  UNIQUE (inscripcion_id, desde)
);

-- Cada vez que un socio entra por la recepción: quién lo dejó pasar, cuándo y
-- si estaba al día. Es su propio registro de quién y cuándo (CLAUDE.md §22),
-- sin una fila de auditoría por ingreso. al_dia en 0 es alguien que entró
-- debiendo porque lo dejaron pasar igual, y deuda es lo que debía.
CREATE TABLE IF NOT EXISTS ingresos_socio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  socio_id INTEGER NOT NULL REFERENCES socios(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  al_dia INTEGER NOT NULL CHECK (al_dia IN (0, 1)),
  deuda REAL NOT NULL DEFAULT 0,
  -- 1 = lo anotó el mismo socio en la pantalla de entrada (hist. §144), con
  -- la sesión del aparato; 0 = la recepción.
  por_pantalla INTEGER NOT NULL DEFAULT 0 CHECK (por_pantalla IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_ingresos_socio ON ingresos_socio(socio_id, fecha);

-- La grilla de clases (hist. §200, idea del usuario del 17 de noviembre): lo
-- que el gimnasio ofrece cada semana. Va con el módulo socios. Una actividad
-- (BJJ, Musculación) es de horario fijo (clases a una hora) o libre (abierta
-- en una franja: se entra cuando se quiere). color: el nombre de uno de los
-- colores de la grilla (lo valida server.js). Nunca se borra: activo = 0.
CREATE TABLE IF NOT EXISTS actividades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  nombre TEXT NOT NULL,
  horario TEXT NOT NULL DEFAULT 'fijo' CHECK (horario IN ('fijo', 'libre')),
  color TEXT NOT NULL DEFAULT 'azul',
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_actividades_nombre ON actividades(organizacion_id, LOWER(nombre)) WHERE activo = 1;

-- Cada horario de una actividad en la semana (0 = lunes), en la hora del
-- negocio, como los horarios de los empleados. En una actividad libre es la
-- franja en que está abierta. Varias pueden ser a la misma hora. detalle: el
-- nivel o el lugar ("Principiantes", "Tatami 2"); cupo: NULL = sin tope. Un
-- horario que se saca queda con activo = 0: la asistencia, cuando exista, lo va
-- a nombrar. sucursal_id NULL = el negocio sin sucursales, o en todas.
CREATE TABLE IF NOT EXISTS clases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actividad_id INTEGER NOT NULL REFERENCES actividades(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  dia_semana INTEGER NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
  desde TEXT NOT NULL,
  hasta TEXT NOT NULL,
  sucursal_id INTEGER REFERENCES sucursales(id),
  detalle TEXT,
  cupo INTEGER CHECK (cupo IS NULL OR cupo > 0),
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
  CHECK (hasta > desde)
);

-- Una clase puede ser de varias actividades a la vez (hist. §202: el sparring
-- del viernes junta Boxeo, MMA y Kickboxing): todas sus actividades, la
-- principal incluida. clases.actividad_id es la principal (la primera, la que
-- le da el color) y server.js escribe las dos cosas juntas; db/index.js copia
-- acá la principal de los horarios de antes. Hija de clases.
CREATE TABLE IF NOT EXISTS clase_actividades (
  clase_id INTEGER NOT NULL REFERENCES clases(id),
  actividad_id INTEGER NOT NULL REFERENCES actividades(id),
  PRIMARY KEY (clase_id, actividad_id)
);

-- Los profes de cada horario: empleados del negocio (hist. §199). Hija de
-- clases; se reemplazan enteros al editar el horario.
CREATE TABLE IF NOT EXISTS clase_profes (
  clase_id INTEGER NOT NULL REFERENCES clases(id),
  empleado_id INTEGER NOT NULL REFERENCES empleados(id),
  PRIMARY KEY (clase_id, empleado_id)
);

-- La asistencia por clase (hist. §226, pedido del usuario del 23 de
-- noviembre; investigado en docs/investigaciones/investigacion-gymdesk.md).
-- clase_fechas: un horario de la grilla en una fecha ("BJJ del martes 24 a
-- las 19"). Nace cuando alguien toma la lista o dice quién la dio; una fecha
-- sin fila es una clase de la que no se anotó nada. estado: 'dada' o
-- 'suspendida' (no se dio: feriado, el profe faltó sin reemplazo). fecha es el
-- día del negocio (AAAA-MM-DD) y cae siempre en el dia_semana de su clase.
CREATE TABLE IF NOT EXISTS clase_fechas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clase_id INTEGER NOT NULL REFERENCES clases(id),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  fecha TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'dada' CHECK (estado IN ('dada', 'suspendida')),
  nota TEXT,
  UNIQUE (clase_id, fecha)
);

-- Quién la dio de verdad: al nacer, los profes de la grilla; uno que no está
-- en clase_profes es un suplente. Se reemplazan enteros al cambiarlos, con su
-- auditoría. Hija de clase_fechas.
-- confirmado (hist. §228): 0 = lo dice la grilla; 1 = lo marcó alguien (desde
-- la clase, o el profe al anotarse en la entrada). El primer profe que se
-- anota en la entrada reemplaza a los de la grilla sin confirmar.
CREATE TABLE IF NOT EXISTS clase_fecha_profes (
  clase_fecha_id INTEGER NOT NULL REFERENCES clase_fechas(id),
  empleado_id INTEGER NOT NULL REFERENCES empleados(id),
  confirmado INTEGER NOT NULL DEFAULT 0 CHECK (confirmado IN (0, 1)),
  PRIMARY KEY (clase_fecha_id, empleado_id)
);

-- Quién vino a la clase de ese día, quién lo anotó y cuándo: es su propio
-- registro de quién y cuándo (CLAUDE.md §22), como ingresos_socio, sin una
-- fila de auditoría por alumno. Sacar a alguien de la lista sí se audita. Es
-- lo que cuenta las clases de cada alumno por actividad (la base de los
-- grados). Hija de clase_fechas.
CREATE TABLE IF NOT EXISTS asistencias_clase (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clase_fecha_id INTEGER NOT NULL REFERENCES clase_fechas(id),
  socio_id INTEGER NOT NULL REFERENCES socios(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  creada TEXT NOT NULL DEFAULT (datetime('now')),
  -- 1 = se anotó él mismo en la pantalla de entrada (hist. §228); 0 = lo
  -- anotó el profe o la recepción desde la clase.
  por_pantalla INTEGER NOT NULL DEFAULT 0 CHECK (por_pantalla IN (0, 1)),
  UNIQUE (clase_fecha_id, socio_id)
);

-- Grados y cinturones (hist. §230, docs/investigaciones/investigacion-gymdesk.md):
-- el módulo `grados`. Cada actividad (BJJ, Judo) tiene su lista, en orden; un
-- alumno puede ser azul en BJJ y amarillo en Judo. Cada fila es un cinturón
-- con sus rayas, como lo dice el profe (Gymdesk pone cada raya como un grado
-- más de la lista; acá son 5 filas en BJJ y no 25). Lo que pide cada paso lo
-- miran las reglas de frontend/js/core/grados.js, y lo dice el cinturón en el
-- que está el alumno (hist. §234):
-- - por = 'clases': clases_cinturon, las clases en este cinturón hasta el
--   siguiente, repartidas parejo entre sus rayas y el salto al siguiente;
-- - por = 'tiempo': meses_paso, cada cuántos meses un paso (el negro de BJJ,
--   un grado cada 3 años).
-- clases_raya, clases y meses son de la forma de antes (clases por raya, y
-- clases y meses mínimos para llegar a cada cinturón): ya no se usan, y se
-- pasaron una vez a clases_cinturon (db/index.js, user_version 4).
-- NULL = no pide eso. color y color2 (la franja del medio de los de chicos,
-- "gris y blanco") son los de COLORES_CINTURON, que valida server.js. Uno que
-- algún alumno tuvo no se borra: activo = 0, y su historial lo sigue nombrando.
CREATE TABLE IF NOT EXISTS grados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  actividad_id INTEGER NOT NULL REFERENCES actividades(id),
  nombre TEXT NOT NULL,
  orden INTEGER NOT NULL,
  color TEXT NOT NULL,
  color2 TEXT,
  rayas INTEGER NOT NULL DEFAULT 0 CHECK (rayas >= 0),
  clases_raya INTEGER CHECK (clases_raya IS NULL OR clases_raya > 0),
  clases INTEGER CHECK (clases IS NULL OR clases > 0),
  meses INTEGER CHECK (meses IS NULL OR meses > 0),
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
  por TEXT NOT NULL DEFAULT 'clases' CHECK (por IN ('clases', 'tiempo')),
  clases_cinturon INTEGER CHECK (clases_cinturon IS NULL OR clases_cinturon > 0),
  meses_paso INTEGER CHECK (meses_paso IS NULL OR meses_paso > 0),
  -- El tiempo de cada paso, si es distinto en cada uno ("36 36 36 36 60 60";
  -- hist. §235). NULL = meses_paso para todos.
  meses_pasos TEXT
);

-- El historial de cada alumno: cada paso (un cinturón, o una raya de su
-- cinturón) con la fecha en que se lo dieron, quién lo anotó y una nota. El
-- grado de hoy es el último de esa actividad; las clases "en el grado" son
-- las de asistencias_clase después de esa fecha, más clases_antes: las que
-- ya llevaba cuando se lo cargó en Nexo (un alumno que ya venía). Es su propio
-- registro de quién y cuándo (CLAUDE.md §22); deshacer el último se audita.
-- Hija de socios.
CREATE TABLE IF NOT EXISTS socio_grados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  socio_id INTEGER NOT NULL REFERENCES socios(id),
  grado_id INTEGER NOT NULL REFERENCES grados(id),
  raya INTEGER NOT NULL DEFAULT 0 CHECK (raya >= 0),
  fecha TEXT NOT NULL,
  clases_antes INTEGER NOT NULL DEFAULT 0 CHECK (clases_antes >= 0),
  nota TEXT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  creada TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_socio_grados ON socio_grados(socio_id, fecha);

-- Trabajos, u órdenes de trabajo (CLAUDE.md §29, hist. §78): lo que un negocio
-- de servicios tiene que hacer para un cliente, con fecha, responsable y
-- estado. El módulo `trabajos` lo puede prender cualquier negocio. No es un
-- circuito de datos propio: al terminarse pasa a una venta con sus renglones,
-- que se cobra y se factura como cualquier otra (venta_id). Puede salir de un
-- presupuesto aceptado (presupuesto_id): ese presupuesto queda convertido en
-- la misma venta. El índice parcial deja un solo trabajo vivo por presupuesto;
-- uno cancelado no cuenta, así se puede volver a programar.
-- estado: pendiente → en_curso → terminado, o cancelado. 'terminado' solo lo
-- pone el cierre, junto con la venta.
-- fecha y hora: cuándo se hace. NULL = todavía sin fecha.
-- lista_precio_id: la del presupuesto, para la venta (mismo criterio que
-- ventas.lista_precio_id).
CREATE TABLE IF NOT EXISTS trabajos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  presupuesto_id INTEGER REFERENCES presupuestos(id),
  titulo TEXT NOT NULL,
  fecha TEXT,
  hora TEXT,
  responsable_id INTEGER REFERENCES usuarios(id),
  estado TEXT NOT NULL DEFAULT 'pendiente'
    CHECK (estado IN ('pendiente', 'en_curso', 'terminado', 'cancelado')),
  notas TEXT,
  lista_precio_id INTEGER REFERENCES listas_precios(id),
  venta_id INTEGER UNIQUE REFERENCES ventas(id),
  fecha_creacion TEXT NOT NULL DEFAULT (datetime('now')),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trabajos_presupuesto_vivo
  ON trabajos(presupuesto_id) WHERE presupuesto_id IS NOT NULL AND estado <> 'cancelado';
CREATE INDEX IF NOT EXISTS idx_trabajos_org_fecha ON trabajos(organizacion_id, fecha);

-- Lo que se va a cobrar por el trabajo: la copia de los renglones del
-- presupuesto, o los que se cargan a mano. Se pueden corregir hasta terminarlo
-- (las horas reales, un material de más). Hija de trabajos.
CREATE TABLE IF NOT EXISTS trabajo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trabajo_id INTEGER NOT NULL REFERENCES trabajos(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  cantidad REAL NOT NULL CHECK (cantidad > 0),
  precio_unitario REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trabajo_items_trabajo ON trabajo_items(trabajo_id);

-- Abonos (CLAUDE.md §29, hist. §79): un servicio que un cliente paga cada
-- tantos meses (mantenimiento, honorarios, una agencia). El módulo `abonos` lo
-- puede prender cualquier negocio. Es el mismo mecanismo que las cuotas de
-- socios: cada período es una venta del servicio, que se cobra como cualquier
-- venta, y server.js las arma al mirar, sin cron (periodosPendientes()).
-- precio y meses: lo que se cobra y cada cuántos meses; cambiarlos rige desde
-- la cuota siguiente, porque cada cuota guarda los suyos.
-- fecha_alta, ciclo_desde y cobrar_desde: lo mismo que en inscripciones_socio.
CREATE TABLE IF NOT EXISTS abonos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  precio REAL NOT NULL,
  meses INTEGER NOT NULL,
  fecha_alta TEXT NOT NULL,
  ciclo_desde TEXT NOT NULL,
  cobrar_desde TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'baja')),
  fecha_baja TEXT,
  notas TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE INDEX IF NOT EXISTS idx_abonos_org ON abonos(organizacion_id, estado);

-- Una fila por período de un abono, con la venta que lo cobra. El UNIQUE de
-- (abono_id, desde) impide cobrar dos veces el mismo período, como en
-- cuotas_socio. Una cuota cuya venta se anula queda bonificada. Hija de abonos.
CREATE TABLE IF NOT EXISTS cuotas_abono (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  abono_id INTEGER NOT NULL REFERENCES abonos(id),
  venta_id INTEGER NOT NULL UNIQUE REFERENCES ventas(id),
  desde TEXT NOT NULL,
  hasta TEXT NOT NULL,
  meses INTEGER NOT NULL,
  precio REAL NOT NULL,
  UNIQUE (abono_id, desde)
);

-- Consultas (CRM, CLAUDE.md §29, hist. §89): los que preguntan y todavía no
-- compraron. El módulo `crm` lo puede prender cualquier negocio, y el tipo de
-- negocio solo decide con qué etapas nace (etapas_crm en perfiles.js, que
-- db/index.js siembra). No es un circuito propio: una oportunidad pasa a
-- cliente, presupuesto, venta o socio con las altas de siempre, y queda
-- vinculada a lo que generó.

-- Las etapas abiertas del embudo, propias de cada negocio y editables. Ganada
-- y Perdida no son filas: son el estado de la oportunidad, comunes a todos.
-- activa = 0 la pausa: no se ofrece para mover, pero las oportunidades que
-- están en ella siguen ahí.
CREATE TABLE IF NOT EXISTS crm_etapas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  orden INTEGER NOT NULL,
  activa INTEGER NOT NULL DEFAULT 1,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (organizacion_id, nombre)
);

-- Una consulta o un cliente potencial.
-- Quién: un cliente que ya existe (cliente_id) o un contacto suelto. El nombre
-- se guarda siempre (contacto_nombre): al pasar a cliente se copia de él.
-- origen: clave de una lista fija de server.js (ORIGENES_CRM), sin CHECK, como
-- productos.unidad.
-- estado: abierta → ganada o perdida; motivo_perdida solo en perdida, y
-- fecha_cierre al cerrarse. etapa_id es en qué etapa quedó.
-- presupuesto_id, venta_id y socio_id: lo que generó. Cuando ese presupuesto
-- se convierte en venta, o sale la venta o el socio, se gana sola.
-- La próxima acción no se guarda: es su actividad pendiente más próxima.
CREATE TABLE IF NOT EXISTS crm_oportunidades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER REFERENCES clientes(id),
  contacto_nombre TEXT NOT NULL,
  contacto_telefono TEXT,
  contacto_email TEXT,
  origen TEXT,
  interes TEXT,
  valor_estimado REAL,
  responsable_id INTEGER REFERENCES usuarios(id),
  etapa_id INTEGER NOT NULL REFERENCES crm_etapas(id),
  estado TEXT NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'ganada', 'perdida')),
  motivo_perdida TEXT,
  fecha_cierre TEXT,
  presupuesto_id INTEGER REFERENCES presupuestos(id),
  venta_id INTEGER REFERENCES ventas(id),
  socio_id INTEGER REFERENCES socios(id),
  fecha TEXT NOT NULL,
  fecha_creacion TEXT NOT NULL DEFAULT (datetime('now')),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE INDEX IF NOT EXISTS idx_crm_oportunidades_org ON crm_oportunidades(organizacion_id, estado, etapa_id);
CREATE INDEX IF NOT EXISTS idx_crm_oportunidades_presupuesto ON crm_oportunidades(presupuesto_id);
CREATE INDEX IF NOT EXISTS idx_crm_oportunidades_cliente ON crm_oportunidades(cliente_id);

-- Llamada, mensaje, visita, nota o tarea. Cuelga de una oportunidad, de un
-- cliente o de los dos (server.js exige al menos uno). Tiene organizacion_id
-- propio para listar "Para hoy" sin pasar por la oportunidad.
-- fecha: para cuándo es; NULL en una nota, que no vence. fecha_hecha: cuándo
-- se marcó hecha.
CREATE TABLE IF NOT EXISTS crm_actividades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  oportunidad_id INTEGER REFERENCES crm_oportunidades(id),
  cliente_id INTEGER REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('llamada', 'mensaje', 'visita', 'nota', 'tarea')),
  descripcion TEXT NOT NULL,
  fecha TEXT,
  hecha INTEGER NOT NULL DEFAULT 0,
  fecha_hecha TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  fecha_creacion TEXT NOT NULL DEFAULT (datetime('now')),
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE INDEX IF NOT EXISTS idx_crm_actividades_pendientes ON crm_actividades(organizacion_id, hecha, fecha);
CREATE INDEX IF NOT EXISTS idx_crm_actividades_oportunidad ON crm_actividades(oportunidad_id);
CREATE INDEX IF NOT EXISTS idx_crm_actividades_cliente ON crm_actividades(cliente_id);

-- Integraciones con canales de venta (etapa G, CLAUDE.md §32). Una fila por
-- negocio y plataforma: Tienda Nube, Mercado Libre y Mercado Pago (hist.
-- §130: no es un canal, es dónde se cobra; usa el permiso, la cuenta y la
-- actividad, y no la lista, el depósito ni los pedidos).
-- - cuenta_externa: la tienda (o el vendedor) del otro lado. Una tienda
--   conectada está en un solo negocio a la vez (índice de abajo): si no, un
--   webhook no sabría a cuál va.
-- - token: el permiso, cifrado (tiendanube.js). NULL al desconectar. Se llama
--   `token` para que la descarga de datos lo saque (db/datos-negocio.js).
-- - lista_precio_id y deposito_id: con qué lista se publica el precio y de
--   qué depósito sale el stock que se publica y la mercadería de cada pedido.
--   NULL = los predeterminados de cada momento, como en una venta.
-- - cuenta_tesoreria_id: adónde entra lo que se cobra en la tienda.
-- - pedidos_desde: los pedidos de antes no se traen (son de antes de Nexo).
CREATE TABLE IF NOT EXISTS integraciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plataforma TEXT NOT NULL CHECK (plataforma IN ('tiendanube', 'mercadolibre', 'mercadopago')),
  estado TEXT NOT NULL DEFAULT 'conectada' CHECK (estado IN ('conectada', 'desconectada')),
  cuenta_externa TEXT NOT NULL,
  nombre_cuenta TEXT,
  url_cuenta TEXT,
  token TEXT,
  lista_precio_id INTEGER REFERENCES listas_precios(id),
  deposito_id INTEGER REFERENCES depositos(id),
  cuenta_tesoreria_id INTEGER REFERENCES cuentas_tesoreria(id),
  pedidos_desde TEXT NOT NULL,
  conectada_en TEXT NOT NULL,
  conectada_por INTEGER REFERENCES usuarios(id),
  ultima_sincronizacion TEXT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  -- La sucursal y la caja de Mercado Pago para el QR del mostrador (hist.
  -- §147), como JSON { sucursal_id, caja_id, caja_externa }. NULL = sin caja:
  -- el mostrador usa el QR del link de pago.
  qr_caja TEXT,
  UNIQUE (organizacion_id, plataforma)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_integraciones_cuenta
  ON integraciones(plataforma, cuenta_externa) WHERE estado = 'conectada';

-- El vínculo explícito entre lo que se vende en el canal y lo de Nexo
-- (CLAUDE.md §32): nunca se deduce por nombre. Se arma al publicar un
-- producto desde Nexo (Tienda Nube) o al elegir a mano qué publicación es qué
-- producto (Mercado Libre). Un producto sin variantes es una sola fila con
-- variante_id NULL (en Tienda Nube tiene igual su variante "virtual"; en
-- Mercado Libre, externo_variante_id es la publicación misma).
-- ultimo_stock y ultimo_precio: lo último que se le mandó al canal, para
-- mandar solo lo que cambió.
-- Un mismo producto puede estar en más de una publicación (en Mercado Libre
-- es común la clásica y la premium): el índice por producto no es único.
CREATE TABLE IF NOT EXISTS integracion_vinculos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  integracion_id INTEGER NOT NULL REFERENCES integraciones(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  externo_producto_id TEXT NOT NULL,
  externo_variante_id TEXT NOT NULL,
  ultimo_stock REAL,
  ultimo_precio REAL,
  creado_en TEXT NOT NULL,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (integracion_id, externo_variante_id)
);
CREATE INDEX IF NOT EXISTS idx_integracion_vinculos_producto
  ON integracion_vinculos(integracion_id, producto_id, variante_id);

-- Cada pedido del canal que llegó a Nexo, una sola vez (UNIQUE): los webhooks
-- se repiten y llegan desordenados, y la pasada periódica vuelve a pedir los
-- recientes. venta_id: la venta que armó. estado:
-- - importado: ya es una venta (cobrada, o por cobrar si el pago es manual);
-- - esperando_pago: pago online sin terminar; no es venta, pero reserva sus
--   unidades en el stock que se publica (hist. §122);
-- - pendiente: no se pudo armar (un producto sin vincular, sin stock); se
--   reintenta solo y desde la página, y `error` dice por qué;
-- - cancelado: se canceló en el canal. Una venta sin cobros se anula sola;
--   con cobros o factura queda para que el negocio la devuelva.
-- datos: el pedido tal como vino, para reintentar sin volver a pedirlo.
CREATE TABLE IF NOT EXISTS integracion_pedidos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  integracion_id INTEGER NOT NULL REFERENCES integraciones(id),
  externo_id TEXT NOT NULL,
  numero TEXT,
  estado TEXT NOT NULL CHECK (estado IN ('importado', 'esperando_pago', 'pendiente', 'cancelado')),
  venta_id INTEGER REFERENCES ventas(id),
  error TEXT,
  datos TEXT,
  recibido_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (integracion_id, externo_id)
);
CREATE INDEX IF NOT EXISTS idx_integracion_pedidos_venta ON integracion_pedidos(venta_id);

-- El registro de la sincronización (CLAUDE.md §32): qué se hizo, cuándo y
-- cómo salió. Complementa la auditoría: las ventas que arma un pedido quedan
-- además en `auditoria`, con actor 'sistema'.
CREATE TABLE IF NOT EXISTS integracion_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  integracion_id INTEGER NOT NULL REFERENCES integraciones(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now')),
  tipo TEXT NOT NULL CHECK (tipo IN ('conexion', 'desconexion', 'publicacion', 'stock', 'pedido', 'webhook', 'pago')),
  resultado TEXT NOT NULL CHECK (resultado IN ('ok', 'error')),
  detalle TEXT NOT NULL,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)
);
CREATE INDEX IF NOT EXISTS idx_integracion_log ON integracion_log(integracion_id, id);

-- La casilla de mail del negocio (hist. §187): con una conectada, las facturas
-- salen desde ahí y no desde la de Nexo. Una por negocio. No va en
-- `integraciones`: no es un canal de venta (no tiene lista, depósito ni
-- pedidos), y la misma cuenta de Gmail puede servir a dos negocios del mismo
-- dueño, que ahí no se permite.
-- - proveedor: 'gmail' (con el permiso de Google). Sin CHECK a propósito: el
--   próximo (un servidor SMTP propio) se suma sin reconstruir la tabla; lo
--   valida server.js.
-- - token: el refresh token, cifrado (gmail.js). NULL una vez desconectada.
-- - estado 'desconectada': la desconectó el negocio, o Google dejó de dar el
--   permiso (motivo dice cuál). Las facturas vuelven a salir desde Nexo.
CREATE TABLE IF NOT EXISTS cuentas_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL UNIQUE REFERENCES organizaciones(id),
  proveedor TEXT NOT NULL,
  direccion TEXT NOT NULL,
  token TEXT,
  estado TEXT NOT NULL DEFAULT 'conectada' CHECK (estado IN ('conectada', 'desconectada')),
  motivo TEXT,
  conectada_en TEXT NOT NULL DEFAULT (datetime('now')),
  conectada_por INTEGER REFERENCES usuarios(id)
);

-- Cada pago de Mercado Pago que llegó a Nexo, una sola vez (hist. §130): los
-- avisos se repiten y la pasada periódica vuelve a mirar los recientes. Hoy
-- solo los que salieron de un link de Nexo (referencia nexo-venta-N). estado:
-- - cobrado: ya es un cobro de la venta (cobro_id), con la comisión y el
--   costo de las cuotas como gastos de la venta;
-- - sin_asignar: no se pudo cobrar (la venta ya estaba paga, anulada, o el
--   pago supera lo que falta); motivo dice por qué, y el negocio decide;
-- - devuelto / en_disputa: Mercado Pago lo devolvió o el cliente lo
--   reclamó después de cobrado. El cobro no se toca solo: queda avisado para
--   hacer la devolución en Nexo.
-- Los importes son los de Mercado Pago (ver desgloseDelPago en
-- mercadopago.js). retenciones va aparte y no es gasto: falta definirlo con
-- un contador (CLAUDE.md, reglas a confirmar). revisado_en: cuándo el negocio
-- marcó como visto uno que pedía atención (sin asignar, devuelto, en disputa).
CREATE TABLE IF NOT EXISTS integracion_pagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  integracion_id INTEGER NOT NULL REFERENCES integraciones(id),
  externo_id TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('cobrado', 'sin_asignar', 'devuelto', 'en_disputa')),
  venta_id INTEGER REFERENCES ventas(id),
  cobro_id INTEGER REFERENCES cobros(id),
  importe REAL NOT NULL,
  comision REAL NOT NULL DEFAULT 0,
  financiacion REAL NOT NULL DEFAULT 0,
  retenciones REAL NOT NULL DEFAULT 0,
  neto REAL,
  medio TEXT,
  cuotas INTEGER,
  pagador TEXT,
  referencia TEXT,
  aprobado_en TEXT,
  libera_en TEXT,
  motivo TEXT,
  revisado_en TEXT,
  recibido_en TEXT NOT NULL,
  actualizado_en TEXT NOT NULL,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  UNIQUE (integracion_id, externo_id)
);
CREATE INDEX IF NOT EXISTS idx_integracion_pagos_venta ON integracion_pagos(venta_id);

-- Lo que cuesta ofrecer cada plan de cuotas sin interés con Mercado Pago, para
-- que el negocio vea de antemano si le conviene (hist. §172). Mercado Pago no
-- da esas tarifas por API: Nexo trae una tabla de referencia (TARIFAS_REFERENCIA
-- en mercadopago.js) y el negocio la corrige con lo que dice su cuenta. Sin
-- filas, se muestra la de referencia como "sin confirmar"; con filas, son las
-- del negocio. costo_pct es sin IVA, como las publica Mercado Pago.
CREATE TABLE IF NOT EXISTS mercadopago_tarifas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  cuotas INTEGER NOT NULL CHECK (cuotas >= 2 AND cuotas <= 60),
  costo_pct REAL NOT NULL CHECK (costo_pct >= 0 AND costo_pct <= 100),
  actualizado_en TEXT NOT NULL,
  UNIQUE (organizacion_id, cuotas)
);

-- La lista de precios de un proveedor (pedido del usuario, 18 de noviembre de
-- 2026): lo que cobra por cada producto, cargado desde su mensaje, su
-- planilla, su PDF o una foto (lista-proveedor.js), o a mano. Cada carga es
-- una lista con su fecha (desde cuándo valen esos precios) y sus renglones;
-- el precio de hoy es el de la última, y las anteriores quedan para ver si
-- subió. No toca el costo del producto, que sale de las compras con el
-- promedio ponderado (CLAUDE.md §7): propone el costo al cargar una compra a
-- ese proveedor y deja comparar proveedores.
CREATE TABLE IF NOT EXISTS proveedor_listas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  fecha TEXT NOT NULL,
  origen TEXT NOT NULL CHECK (origen IN ('mensaje', 'archivo', 'foto', 'a_mano')),
  precios_sin_iva INTEGER NOT NULL DEFAULT 0 CHECK (precios_sin_iva IN (0, 1)),
  usuario_id INTEGER REFERENCES usuarios(id),
  creado TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Un producto (o una variante) en una lista. precio es el de una unidad con
-- IVA, como el costo unitario de una compra: si la lista era por bulto o sin
-- IVA, ya está pasado. descripcion: cómo lo llama el proveedor. variante_id
-- nulo en un producto con variantes: el mismo precio para todas.
CREATE TABLE IF NOT EXISTS proveedor_precios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lista_id INTEGER NOT NULL REFERENCES proveedor_listas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  variante_id INTEGER REFERENCES producto_variantes(id),
  descripcion TEXT,
  precio REAL NOT NULL CHECK (precio >= 0)
);
