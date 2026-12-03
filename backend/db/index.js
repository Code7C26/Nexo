import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { respaldarBase, rutasDeRespaldo } from './respaldo.js';
import { MODULOS, etapasCrmDelPreset, modulosDelPreset } from '../perfiles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// NEXO_DB_PATH permite apuntar el servidor a otra base (pruebas, copias de
// verificación) sin tocar la real. Sin la variable, la base de siempre.
const { dbPath, dir: dirRespaldos } = rutasDeRespaldo(__dirname);

// Respaldo ANTES de abrir la base: lo que sigue (schema.sql, los rebuilds)
// puede reescribir tablas enteras. Si el respaldo falla se corta el arranque a
// propósito: seguir sin red de seguridad es peor que no arrancar. NEXO_BACKUP=off
// lo apaga (pruebas); NEXO_BACKUP_DIR cambia el destino, por ejemplo a una
// carpeta sincronizada con la nube. Ver db/respaldo.js (CLAUDE.md §35).
if (process.env.NEXO_BACKUP !== 'off') {
  let respaldo;
  try {
    respaldo = respaldarBase({ dbPath, dir: dirRespaldos });
  } catch (err) {
    throw new Error(
      `No se pudo respaldar la base antes de arrancar. Revisá el espacio y los permisos de ${dirRespaldos} ` +
        '(o arrancá con NEXO_BACKUP=off bajo tu responsabilidad: las migraciones son destructivas).',
      { cause: err }
    );
  }
  if (respaldo.creado) console.log(`Respaldo de la base: ${respaldo.archivo}`);
  if (respaldo.noEliminados?.length) {
    console.warn(`No se pudieron borrar respaldos viejos (¿abiertos en otro programa?): ${respaldo.noEliminados.join(', ')}`);
  }
}

const db = new DatabaseSync(dbPath);

// Cómo escribe SQLite (hist. §161). Con el modo de fábrica (journal DELETE y
// synchronous FULL) cada transacción esperaba varias escrituras forzadas al
// disco: unos 6 ms en el servidor, con node:sqlite bloqueando a todos mientras
// tanto. WAL con synchronous NORMAL es la configuración estándar de SQLite para
// una aplicación web: la base nunca se corrompe, y lo único que puede perderse
// ante un corte de la máquina (no de Nexo) son las últimas transacciones de esos
// segundos. El respaldo usa VACUUM INTO, que copia bien en este modo. El
// busy_timeout es para los scripts que la abren mientras el servidor escribe.
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA busy_timeout = 5000');

const schemaSql = readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
// Se mira antes de que schema.sql cree las tablas nuevas: la migración de
// módulos de hist. §89 (más abajo) corre una sola vez, en el arranque que trae
// las consultas, y no vuelve a prender el módulo si después el admin lo apaga.
const crmYaExistia = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'crm_etapas'").get());
db.exec(schemaSql);

// integracion_vinculos: el índice único por producto (hist. §121) impedía
// vincular un producto a dos publicaciones de Mercado Libre. schema.sql ya
// crea el índice nuevo, que no es único; acá se borra el viejo. Re-ejecutable.
db.exec('DROP INDEX IF EXISTS idx_integracion_vinculos_nexo');

// organizaciones: no es un dato de ejemplo, es infraestructura real —
// usuarios.organizacion_id la necesita para existir, y desde la Etapa A
// (CLAUDE.md §28) todas las tablas de negocio cuelgan de ella. Se siembra
// acá, antes que nada, porque el rebuild de catálogos de abajo y el seed del
// depósito principal ya necesitan una organización a la que asignar filas.
const { count: orgCount } = db.prepare('SELECT COUNT(*) AS count FROM organizaciones').get();
if (orgCount === 0) {
  db.prepare('INSERT INTO organizaciones (nombre) VALUES (?)').run('Mi negocio');
}
const primeraOrganizacionId = db.prepare('SELECT id FROM organizaciones ORDER BY id LIMIT 1').get().id;

// cuentas_tesoreria.saldo_inicial: la plata que ya había antes de usar el
// sistema. Las cuentas que ya existen arrancan en 0, así que su saldo
// sigue siendo exactamente la suma de sus movimientos — el número que se
// venía calculando hasta ahora no cambia. Va antes del rebuild de catálogos
// de abajo porque su INSERT..SELECT la lee.
const cuentasColumnas = db.prepare('PRAGMA table_info(cuentas_tesoreria)').all();
if (!cuentasColumnas.some((col) => col.name === 'saldo_inicial')) {
  db.exec('ALTER TABLE cuentas_tesoreria ADD COLUMN saldo_inicial REAL NOT NULL DEFAULT 0');
}

// Catálogos por organización (Etapa A, CLAUDE.md §28): categorias,
// listas_precios, depositos, cuentas_tesoreria y categorias_gasto pasan de
// UNIQUE(nombre) global a UNIQUE(organizacion_id, nombre), con
// organizacion_id NOT NULL (ver el porqué en schema.sql, comentario de
// categorias). Hace falta rebuild y no un ALTER: el UNIQUE de columna es un
// índice automático que SQLite no deja tirar. Mismo procedimiento que el
// rebuild de compras, que también es tabla padre de FKs: los id se
// preservan, así que productos.categoria_id, cobros.cuenta_tesoreria_id,
// movimientos_stock.deposito_id, etc. siguen apuntando a la misma fila.
// Todas las filas existentes quedan en la primera organización: hasta acá
// los catálogos eran globales, y la única empresa real es esa.
// Va al principio del archivo para que todo lo que sigue (seeds incluidos)
// ya encuentre estas tablas en su forma final. saldo_tesoreria apunta a
// cuentas_tesoreria, así que se tira antes del RENAME (SQLite valida las
// vistas durante esa operación) y se recrea más abajo, con el resto de la
// definición de esa vista.
const CATALOGOS_POR_ORGANIZACION = [
  {
    tabla: 'categorias',
    columnas: 'id, nombre, activa',
    definicion: `
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      activa INTEGER NOT NULL DEFAULT 1,
      organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
      UNIQUE (organizacion_id, nombre)`
  },
  {
    tabla: 'listas_precios',
    columnas: 'id, nombre, activa, es_predeterminada',
    definicion: `
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      activa INTEGER NOT NULL DEFAULT 1,
      es_predeterminada INTEGER NOT NULL DEFAULT 0,
      organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
      UNIQUE (organizacion_id, nombre)`
  },
  {
    tabla: 'depositos',
    columnas: 'id, nombre, direccion, activo, es_predeterminado',
    definicion: `
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      direccion TEXT,
      activo INTEGER NOT NULL DEFAULT 1,
      es_predeterminado INTEGER NOT NULL DEFAULT 0,
      organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
      UNIQUE (organizacion_id, nombre)`
  },
  {
    tabla: 'cuentas_tesoreria',
    columnas: 'id, nombre, tipo, saldo_inicial',
    vistas: ['saldo_tesoreria'],
    definicion: `
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('efectivo', 'banco', 'mercadopago', 'otro')),
      saldo_inicial REAL NOT NULL DEFAULT 0,
      organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
      UNIQUE (organizacion_id, nombre)`
  },
  {
    tabla: 'categorias_gasto',
    columnas: 'id, nombre, tipo, activa',
    definicion: `
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('operativo', 'inversion', 'retiro')),
      activa INTEGER NOT NULL DEFAULT 1,
      organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
      UNIQUE (organizacion_id, nombre)`
  }
];
for (const { tabla, columnas, definicion, vistas = [] } of CATALOGOS_POR_ORGANIZACION) {
  const actual = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabla);
  if (actual && !actual.sql.includes('UNIQUE (organizacion_id, nombre)')) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      for (const vista of vistas) {
        db.exec(`DROP VIEW IF EXISTS ${vista}`);
      }
      db.exec(`CREATE TABLE ${tabla}_nueva (${definicion})`);
      db.prepare(
        `INSERT INTO ${tabla}_nueva (${columnas}, organizacion_id)
         SELECT ${columnas}, ? FROM ${tabla}`
      ).run(primeraOrganizacionId);
      db.exec(`DROP TABLE ${tabla}`);
      db.exec(`ALTER TABLE ${tabla}_nueva RENAME TO ${tabla}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// `CREATE TABLE IF NOT EXISTS` no altera una tabla que ya existe, así que
// facturas.venta_id (agregada después de que nexo.db ya tenía datos) se
// migra a mano acá. Nullable y aditiva: las filas viejas quedan en NULL.
const facturasColumnas = db.prepare('PRAGMA table_info(facturas)').all();
if (!facturasColumnas.some((col) => col.name === 'venta_id')) {
  db.exec('ALTER TABLE facturas ADD COLUMN venta_id INTEGER REFERENCES ventas(id)');
}

// Una venta no debería poder facturarse dos veces. Índice único parcial
// (solo exige unicidad cuando venta_id no es NULL, para no romper las
// facturas sueltas sin venta asociada).
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_facturas_venta_id ON facturas(venta_id) WHERE venta_id IS NOT NULL'
);

// Mismo criterio para presupuestos: dos presupuestos distintos no pueden
// reclamar la misma venta. Parcial también, porque venta_id está en NULL
// mientras el presupuesto no se convirtió (que es la mayoría del tiempo).
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_presupuestos_venta_id ON presupuestos(venta_id) WHERE venta_id IS NOT NULL'
);
// Una devolución puede respaldar una nota de crédito (CLAUDE.md §16 y
// §17), igual que una venta respalda una factura. Aditivo y nullable:
// las facturas ya emitidas no tienen devolución detrás.
const facturasColumnas2 = db.prepare('PRAGMA table_info(facturas)').all();
if (!facturasColumnas2.some((col) => col.name === 'devolucion_id')) {
  db.exec('ALTER TABLE facturas ADD COLUMN devolucion_id INTEGER REFERENCES devoluciones(id)');
}

// Una devolución no puede tener dos notas de crédito: mismo patrón que
// idx_facturas_venta_id, parcial porque la mayoría de las facturas no
// respaldan una devolución.
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_facturas_devolucion_id ON facturas(devolucion_id) WHERE devolucion_id IS NOT NULL'
);

// Estructura de comprobante fiscal (ver el comentario largo en
// schema.sql): tipo/letra/punto_venta con default, y numero nullable
// porque en una base nueva lo asigna la aplicación al emitir.
if (!facturasColumnas.some((col) => col.name === 'tipo')) {
  db.exec(
    "ALTER TABLE facturas ADD COLUMN tipo TEXT NOT NULL DEFAULT 'factura' CHECK (tipo IN ('factura', 'nota_credito', 'nota_debito'))"
  );
  db.exec("ALTER TABLE facturas ADD COLUMN letra TEXT NOT NULL DEFAULT 'B' CHECK (letra IN ('A', 'B', 'C'))");
  db.exec('ALTER TABLE facturas ADD COLUMN punto_venta INTEGER NOT NULL DEFAULT 1');
  db.exec('ALTER TABLE facturas ADD COLUMN numero INTEGER');

  // Backfill de las facturas que ya existían: todas caen en el mismo
  // grupo (punto_venta=1, tipo='factura', letra='B', recién puestos por
  // el DEFAULT de arriba), así que numerarlas correlativas por orden de
  // id les da una numeración válida y sin huecos.
  const facturasViejas = db.prepare('SELECT id FROM facturas ORDER BY id').all();
  const asignarNumero = db.prepare('UPDATE facturas SET numero = ? WHERE id = ?');
  facturasViejas.forEach((f, i) => asignarNumero.run(i + 1, f.id));
}

// La numeración es por (punto de venta, tipo, letra): cada combinación
// tiene su propia serie. El índice es la garantía real de que no se
// repite un número — calcular MAX(numero)+1 y después insertar no es
// atómico, así que dos facturaciones simultáneas podrían pedir el mismo.
// Se migra a incluir organizacion_id más abajo (Etapa A, después de que esa
// columna existe en `facturas`), ver ahí el motivo.
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_facturas_numeracion ON facturas(punto_venta, tipo, letra, numero)'
);

// venta_items.costo_unitario_historico: foto del costo del producto al
// momento de vender (ver comentario en schema.sql). Las filas viejas
// quedan en 0 porque no hay forma de reconstruir retroactivamente qué
// costo tenía el producto en ese momento exacto.
const ventaItemsColumnas = db.prepare('PRAGMA table_info(venta_items)').all();
if (!ventaItemsColumnas.some((col) => col.name === 'costo_unitario_historico')) {
  db.exec('ALTER TABLE venta_items ADD COLUMN costo_unitario_historico REAL NOT NULL DEFAULT 0');
}

// movimientos_stock: reemplazo de origen_id (sin FK real) por venta_id /
// compra_id (con FK real). Se agregan y se backfillean desde las
// columnas viejas, que quedan sin usar pero no se borran (ver schema.sql).
const movimientosColumnas = db.prepare('PRAGMA table_info(movimientos_stock)').all();
if (!movimientosColumnas.some((col) => col.name === 'venta_id')) {
  db.exec('ALTER TABLE movimientos_stock ADD COLUMN venta_id INTEGER REFERENCES ventas(id)');
  db.exec('ALTER TABLE movimientos_stock ADD COLUMN compra_id INTEGER REFERENCES compras(id)');
  db.exec(
    "UPDATE movimientos_stock SET venta_id = origen_id WHERE origen = 'venta' AND origen_id IS NOT NULL"
  );
  db.exec(
    "UPDATE movimientos_stock SET compra_id = origen_id WHERE origen = 'compra' AND origen_id IS NOT NULL"
  );
}

// movimientos_stock.costo_unitario: costo con el envío prorrateado (ver
// compra_items.costo_real_unitario más abajo). Va acá, antes de los tres
// rebuilds de movimientos_stock que siguen, porque sus INSERT..SELECT leen
// esta columna: en una base anterior a ella, el primer rebuild reventaba con
// "no such column: costo_unitario" en todos los arranques.
if (!movimientosColumnas.some((col) => col.name === 'costo_unitario')) {
  db.exec('ALTER TABLE movimientos_stock ADD COLUMN costo_unitario REAL');
}

// movimientos_stock: agregar 'devolucion' al CHECK de origen y la columna
// devolucion_id obliga a reconstruir la tabla (SQLite no permite modificar
// un CHECK con ALTER TABLE) — mismo procedimiento ya usado para compras y
// movimientos_tesoreria más abajo. Es seguro: los id se preservan, y
// ninguna tabla referencia a movimientos_stock con FK.
// La vista stock_actual (schema.sql) apunta a esta tabla, así que hay que
// tirarla antes del RENAME (SQLite la valida durante esa operación) y
// recrearla dentro de la misma transacción — a diferencia de
// saldo_tesoreria, esta vista no se vuelve a crear más abajo en este
// archivo, porque ya se creó al correr schema.sql al principio.
const movimientosStockSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_stock'")
  .get();
if (movimientosStockSql && !movimientosStockSql.sql.includes("'devolucion'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS stock_actual');
    db.exec(`
      CREATE TABLE movimientos_stock_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        producto_id INTEGER NOT NULL REFERENCES productos(id),
        tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
        cantidad REAL NOT NULL,
        origen TEXT NOT NULL CHECK (origen IN ('venta', 'compra', 'ajuste_manual', 'devolucion')),
        origen_id INTEGER,
        venta_id INTEGER REFERENCES ventas(id),
        compra_id INTEGER REFERENCES compras(id),
        devolucion_id INTEGER REFERENCES devoluciones(id),
        fecha TEXT NOT NULL DEFAULT (date('now')),
        costo_unitario REAL,
        nota TEXT
      )
    `);
    db.exec(`
      INSERT INTO movimientos_stock_nueva
             (id, producto_id, tipo, cantidad, origen, origen_id, venta_id, compra_id, fecha, costo_unitario, nota)
      SELECT  id, producto_id, tipo, cantidad, origen, origen_id, venta_id, compra_id, fecha, costo_unitario, nota
        FROM movimientos_stock
    `);
    db.exec('DROP TABLE movimientos_stock');
    db.exec('ALTER TABLE movimientos_stock_nueva RENAME TO movimientos_stock');
    db.exec(`
      CREATE VIEW stock_actual AS
      SELECT producto_id,
             SUM(CASE tipo
                   WHEN 'entrada' THEN cantidad
                   WHEN 'salida' THEN -cantidad
                   ELSE cantidad
                 END) AS cantidad
      FROM movimientos_stock
      GROUP BY producto_id
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// movimientos_stock: agregar 'devolucion_proveedor' al CHECK de origen y
// la columna devolucion_proveedor_id — mismo motivo y mismo procedimiento
// que el rebuild de arriba que agregó 'devolucion'. devoluciones_proveedor
// ya existe en este punto (se creó al correr schema.sql al principio del
// archivo), así que la FK resuelve bien.
const movimientosStockSql2 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_stock'")
  .get();
if (movimientosStockSql2 && !movimientosStockSql2.sql.includes("'devolucion_proveedor'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS stock_actual');
    db.exec(`
      CREATE TABLE movimientos_stock_nueva2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        producto_id INTEGER NOT NULL REFERENCES productos(id),
        tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
        cantidad REAL NOT NULL,
        origen TEXT NOT NULL CHECK (origen IN ('venta', 'compra', 'ajuste_manual', 'devolucion', 'devolucion_proveedor')),
        origen_id INTEGER,
        venta_id INTEGER REFERENCES ventas(id),
        compra_id INTEGER REFERENCES compras(id),
        devolucion_id INTEGER REFERENCES devoluciones(id),
        devolucion_proveedor_id INTEGER REFERENCES devoluciones_proveedor(id),
        fecha TEXT NOT NULL DEFAULT (date('now')),
        costo_unitario REAL,
        nota TEXT
      )
    `);
    db.exec(`
      INSERT INTO movimientos_stock_nueva2
             (id, producto_id, tipo, cantidad, origen, origen_id, venta_id, compra_id, devolucion_id, fecha, costo_unitario, nota)
      SELECT  id, producto_id, tipo, cantidad, origen, origen_id, venta_id, compra_id, devolucion_id, fecha, costo_unitario, nota
        FROM movimientos_stock
    `);
    db.exec('DROP TABLE movimientos_stock');
    db.exec('ALTER TABLE movimientos_stock_nueva2 RENAME TO movimientos_stock');
    db.exec(`
      CREATE VIEW stock_actual AS
      SELECT producto_id,
             SUM(CASE tipo
                   WHEN 'entrada' THEN cantidad
                   WHEN 'salida' THEN -cantidad
                   ELSE cantidad
                 END) AS cantidad
      FROM movimientos_stock
      GROUP BY producto_id
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}
// depositos: el depósito predeterminado de la primera organización se
// siembra acá arriba (y no con el resto de los catálogos base al final del
// archivo, ver sembrarCatalogosBase) porque el rebuild de movimientos_stock
// que sigue necesita que ya exista para poder backfillear deposito_id en los
// movimientos históricos — que, por ser anteriores a la Etapa A, son todos
// de esa organización.
const { count: depositosCount } = db
  .prepare('SELECT COUNT(*) AS count FROM depositos WHERE organizacion_id = ?')
  .get(primeraOrganizacionId);
let depositoPrincipalId;
if (depositosCount === 0) {
  ({ lastInsertRowid: depositoPrincipalId } = db
    .prepare('INSERT INTO depositos (nombre, es_predeterminado, organizacion_id) VALUES (?, 1, ?)')
    .run('Depósito principal', primeraOrganizacionId));
} else {
  depositoPrincipalId = db
    .prepare('SELECT id FROM depositos WHERE es_predeterminado = 1 AND organizacion_id = ?')
    .get(primeraOrganizacionId)?.id;
}

// movimientos_stock: agregar deposito_id (CLAUDE.md §5/§19 — el stock se
// maneja por producto Y depósito, no como un total global único) y
// transferencia_id, más 'transferencia' al CHECK de origen. Mismo motivo y
// procedimiento que los dos rebuilds de arriba. Todo el historial existente
// se backfillea al depósito principal recién creado (o al que ya era
// predeterminado, si esta migración corre sobre una base que ya tenía
// depósitos de una corrida anterior cortada a la mitad) — así el stock
// actual de cada producto, sumado entre depósitos, da exactamente el mismo
// número que daba antes de esta etapa: no se mueve ni una unidad, solo se
// le pone nombre a dónde ya estaba.
const movimientosStockSql3 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_stock'")
  .get();
if (movimientosStockSql3 && !movimientosStockSql3.sql.includes('deposito_id')) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS stock_actual');
    db.exec('DROP VIEW IF EXISTS stock_por_deposito');
    db.exec(`
      CREATE TABLE movimientos_stock_nueva3 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        producto_id INTEGER NOT NULL REFERENCES productos(id),
        deposito_id INTEGER NOT NULL REFERENCES depositos(id),
        tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
        cantidad REAL NOT NULL,
        origen TEXT NOT NULL CHECK (origen IN ('venta', 'compra', 'ajuste_manual', 'devolucion', 'devolucion_proveedor', 'transferencia')),
        origen_id INTEGER,
        venta_id INTEGER REFERENCES ventas(id),
        compra_id INTEGER REFERENCES compras(id),
        devolucion_id INTEGER REFERENCES devoluciones(id),
        devolucion_proveedor_id INTEGER REFERENCES devoluciones_proveedor(id),
        transferencia_id INTEGER REFERENCES transferencias(id),
        fecha TEXT NOT NULL DEFAULT (date('now')),
        costo_unitario REAL,
        nota TEXT
      )
    `);
    db.exec(`
      INSERT INTO movimientos_stock_nueva3
             (id, producto_id, deposito_id, tipo, cantidad, origen, origen_id, venta_id, compra_id, devolucion_id, devolucion_proveedor_id, fecha, costo_unitario, nota)
      SELECT  id, producto_id, ${depositoPrincipalId}, tipo, cantidad, origen, origen_id, venta_id, compra_id, devolucion_id, devolucion_proveedor_id, fecha, costo_unitario, nota
        FROM movimientos_stock
    `);
    db.exec('DROP TABLE movimientos_stock');
    db.exec('ALTER TABLE movimientos_stock_nueva3 RENAME TO movimientos_stock');
    db.exec(`
      CREATE VIEW stock_actual AS
      SELECT producto_id,
             SUM(CASE tipo
                   WHEN 'entrada' THEN cantidad
                   WHEN 'salida' THEN -cantidad
                   ELSE cantidad
                 END) AS cantidad
      FROM movimientos_stock
      GROUP BY producto_id
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// El índice y stock_por_deposito se crean acá, incondicionales con
// IF NOT EXISTS, en vez de adentro del bloque de arriba: en una base
// FRESCA, schema.sql ya creó movimientos_stock CON deposito_id desde el
// vamos (el guard de arriba da false y el rebuild entero se saltea), así
// que si estas dos líneas vivieran solo adentro del rebuild, una base
// nueva se quedaría sin índice y sin la vista. stock_por_deposito no puede
// vivir en schema.sql: su cuerpo referencia deposito_id, columna que en
// una base existente todavía no está la primera vez que schema.sql corre
// (falla con "no such column") — mismo motivo por el que saldo_tesoreria
// tampoco vive ahí.
db.exec(
  'CREATE INDEX IF NOT EXISTS idx_movimientos_stock_producto_deposito ON movimientos_stock(producto_id, deposito_id)'
);
db.exec(`
  CREATE VIEW IF NOT EXISTS stock_por_deposito AS
  SELECT producto_id,
         deposito_id,
         SUM(CASE tipo
               WHEN 'entrada' THEN cantidad
               WHEN 'salida' THEN -cantidad
               ELSE cantidad
             END) AS cantidad
  FROM movimientos_stock
  GROUP BY producto_id, deposito_id
`);

// compras.estado_envio: informativo, no afecta el stock. Las compras
// viejas quedan en 'recibido' (el default), que es lo correcto: ya
// habían sumado su stock, así que conceptualmente ya estaban recibidas.
const comprasColumnas = db.prepare('PRAGMA table_info(compras)').all();
if (!comprasColumnas.some((col) => col.name === 'estado_envio')) {
  db.exec(
    "ALTER TABLE compras ADD COLUMN estado_envio TEXT NOT NULL DEFAULT 'recibido' CHECK (estado_envio IN ('pedido', 'en_camino', 'recibido'))"
  );
}

// compras: agregar 'borrador' al CHECK de estado obliga a reconstruir la
// tabla, porque SQLite no permite modificar un CHECK con ALTER TABLE. Se
// hace copiando las filas a una tabla nueva y renombrando. Es seguro
// porque los id se preservan tal cual, así que las FK que apuntan acá
// (compra_items, pagos, movimientos_stock, movimientos_cc_proveedores)
// siguen resolviendo a la misma compra.
// Va antes de los ALTER de compras que siguen (deposito_id, condicion_pago,
// fecha_vencimiento, organizacion_id) y después del de estado_envio, que su
// INSERT..SELECT lee: el cuerpo de un rebuild es una foto de la tabla del día
// en que se escribió, así que toda columna agregada por ALTER antes de que
// corra se pierde. Regla para cualquier ALTER nuevo: va después del último
// rebuild de su tabla.
const comprasSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'compras'")
  .get();
if (comprasSql && !comprasSql.sql.includes('borrador')) {
  // Las compras que ya existían sumaron su stock al crearse (era la regla
  // vieja), así que arrancan con stock_aplicado = 1 para que marcarlas
  // como recibidas no lo vuelva a sumar. Las anuladas quedan en 0 porque
  // su stock ya fue revertido.
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE compras_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
        fecha TEXT NOT NULL DEFAULT (date('now')),
        estado TEXT NOT NULL CHECK (estado IN ('borrador', 'activa', 'anulada')) DEFAULT 'borrador',
        estado_envio TEXT NOT NULL CHECK (estado_envio IN ('pedido', 'en_camino', 'recibido')) DEFAULT 'pedido',
        costo_envio REAL NOT NULL DEFAULT 0,
        stock_aplicado INTEGER NOT NULL DEFAULT 0
      )
    `);
    db.exec(`
      INSERT INTO compras_nueva (id, proveedor_id, fecha, estado, estado_envio, costo_envio, stock_aplicado)
      SELECT id, proveedor_id, fecha, estado, estado_envio, 0,
             CASE WHEN estado = 'anulada' THEN 0 ELSE 1 END
        FROM compras
    `);
    db.exec('DROP TABLE compras');
    db.exec('ALTER TABLE compras_nueva RENAME TO compras');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// deposito_id en las operaciones que mueven stock (venta, compra,
// devolución, devolución a proveedor): de qué depósito salió o a cuál
// entró la mercadería de esa operación puntual (CLAUDE.md §19). Nullable,
// mismo criterio que lista_precio_id en ventas/presupuestos: NULL significa
// "el predeterminado de ese momento", no un id fijo copiado — si el día de
// mañana cambia cuál depósito es el predeterminado, las operaciones viejas
// sin depósito propio lo siguen solas.
const ventasColumnasDeposito = db.prepare('PRAGMA table_info(ventas)').all();
if (!ventasColumnasDeposito.some((col) => col.name === 'deposito_id')) {
  db.exec('ALTER TABLE ventas ADD COLUMN deposito_id INTEGER REFERENCES depositos(id)');
}
const comprasColumnasDeposito = db.prepare('PRAGMA table_info(compras)').all();
if (!comprasColumnasDeposito.some((col) => col.name === 'deposito_id')) {
  db.exec('ALTER TABLE compras ADD COLUMN deposito_id INTEGER REFERENCES depositos(id)');
}
const devolucionesColumnasDeposito = db.prepare('PRAGMA table_info(devoluciones)').all();
if (!devolucionesColumnasDeposito.some((col) => col.name === 'deposito_id')) {
  db.exec('ALTER TABLE devoluciones ADD COLUMN deposito_id INTEGER REFERENCES depositos(id)');
}
const devolucionesProveedorColumnasDeposito = db.prepare('PRAGMA table_info(devoluciones_proveedor)').all();
if (!devolucionesProveedorColumnasDeposito.some((col) => col.name === 'deposito_id')) {
  db.exec('ALTER TABLE devoluciones_proveedor ADD COLUMN deposito_id INTEGER REFERENCES depositos(id)');
}

// condicion_pago / fecha_vencimiento en ventas y compras: el plazo pactado
// y la fecha en que la deuda vence, para que el aging de cuentas corrientes
// mida contra el vencimiento real y no contra la fecha de la operación (que
// era la limitación explícita que tenía el reporte hasta ahora).
//
// El backfill deja las operaciones existentes como si hubieran sido de
// contado (vencimiento = su propia fecha). No es una suposición sobre lo que
// se pactó de verdad en cada una: es el único valor que hace que el reporte
// siga dando exactamente los mismos días y el mismo orden que daba antes de
// esta migración, así que nada cambia de lugar retroactivamente y el
// resultado se puede comparar 1:1 pre/post. El WHERE ... IS NULL lo hace
// idempotente y, de paso, evita pisar una operación que ya tenga vencimiento
// propio si esta migración vuelve a correr.
const ventasColumnasVenc = db.prepare('PRAGMA table_info(ventas)').all();
if (!ventasColumnasVenc.some((col) => col.name === 'condicion_pago')) {
  db.exec('ALTER TABLE ventas ADD COLUMN condicion_pago TEXT');
}
if (!ventasColumnasVenc.some((col) => col.name === 'fecha_vencimiento')) {
  db.exec('ALTER TABLE ventas ADD COLUMN fecha_vencimiento TEXT');
}
const comprasColumnasVenc = db.prepare('PRAGMA table_info(compras)').all();
if (!comprasColumnasVenc.some((col) => col.name === 'condicion_pago')) {
  db.exec('ALTER TABLE compras ADD COLUMN condicion_pago TEXT');
}
if (!comprasColumnasVenc.some((col) => col.name === 'fecha_vencimiento')) {
  db.exec('ALTER TABLE compras ADD COLUMN fecha_vencimiento TEXT');
}
db.exec(`
  UPDATE ventas
     SET fecha_vencimiento = fecha, condicion_pago = COALESCE(condicion_pago, 'contado')
   WHERE fecha_vencimiento IS NULL;
  UPDATE compras
     SET fecha_vencimiento = fecha, condicion_pago = COALESCE(condicion_pago, 'contado')
   WHERE fecha_vencimiento IS NULL;
`);

// productos.stock_minimo / stock_maximo: umbrales de la alerta de stock.
// Los productos viejos quedan con mínimo 0 y máximo NULL, o sea sin
// alerta configurada, que es el comportamiento neutro esperado hasta que
// alguien defina los umbrales de ese producto desde su ficha.
const productosColumnas = db.prepare('PRAGMA table_info(productos)').all();
if (!productosColumnas.some((col) => col.name === 'stock_minimo')) {
  db.exec('ALTER TABLE productos ADD COLUMN stock_minimo REAL NOT NULL DEFAULT 0');
  db.exec('ALTER TABLE productos ADD COLUMN stock_maximo REAL');
}

// productos.categoria_id: la tabla `categorias` la crea sola el
// CREATE TABLE IF NOT EXISTS de arriba (es una tabla nueva, no hace falta
// migrarla), pero la columna en `productos` sí, porque esa tabla ya
// existía. Nullable: los productos ya cargados quedan sin categoría, que
// es el estado neutro hasta que alguien la asigne desde la ficha.
if (!productosColumnas.some((col) => col.name === 'categoria_id')) {
  db.exec('ALTER TABLE productos ADD COLUMN categoria_id INTEGER REFERENCES categorias(id)');
}

// productos.margen_objetivo: umbral opcional para la alerta de margen bajo.
// Nullable: sin objetivo cargado no hay alerta, comportamiento neutro para
// todo producto existente hasta que alguien lo defina desde la ficha.
if (!productosColumnas.some((col) => col.name === 'margen_objetivo')) {
  db.exec('ALTER TABLE productos ADD COLUMN margen_objetivo REAL');
}

// productos.organizacion_id: primera tabla de negocio (de ~38) en sumar la
// columna que prepara Nexo para multi-tenant (CLAUDE.md §28). Se suma
// nullable porque un ALTER no puede agregar una columna NOT NULL sin
// default; pasa a obligatoria en el rebuild de hist. §64, al final del
// archivo, igual que en el resto de las tablas que siguieron este patrón.
// El backfill (re-ejecutable, solo toca filas en NULL) va más abajo, después
// de que se siembra la fila de `organizaciones`, porque en una base nueva
// esa tabla todavía está vacía en este punto del arranque.
if (!productosColumnas.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE productos ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
// productos(id, organizacion_id) único: es la clave a la que apunta la FK
// compuesta de producto_variantes (ver schema.sql). Va pegado al ALTER y no
// con el resto de la migración de hist. §64: en una base anterior a las
// variantes, schema.sql ya creó producto_variantes con esa FK, y sin este
// índice SQLite rechaza cualquier UPDATE de productos.organizacion_id (el
// backfill de más abajo) con "foreign key mismatch". id ya es único, así
// que crearlo no puede fallar.
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_id_org ON productos(id, organizacion_id)');

// clientes.organizacion_id / proveedores.organizacion_id: mismo patrón que
// productos.organizacion_id de arriba, mismos motivos (Etapa A, CLAUDE.md
// §28). El backfill de las tres columnas se hace en un solo bloque más
// abajo, después de que se siembra la fila de `organizaciones`.
const clientesColumnasOrg = db.prepare('PRAGMA table_info(clientes)').all();
if (!clientesColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE clientes ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
const proveedoresColumnasOrg = db.prepare('PRAGMA table_info(proveedores)').all();
if (!proveedoresColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE proveedores ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// ventas.organizacion_id / compras.organizacion_id: siguiente lote del mismo
// patrón (Etapa A, CLAUDE.md §28), sobre las dos cabeceras transaccionales
// más centrales. venta_items/compra_items no suman columna propia: se
// filtran vía JOIN a su cabecera, que ya queda organizada acá.
const ventasColumnasOrg = db.prepare('PRAGMA table_info(ventas)').all();
if (!ventasColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE ventas ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
const comprasColumnasOrg = db.prepare('PRAGMA table_info(compras)').all();
if (!comprasColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE compras ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// presupuestos.organizacion_id / facturas.organizacion_id: siguiente lote del
// mismo patrón (Etapa A, CLAUDE.md §28), sobre la misma familia
// transaccional. presupuesto_items no suma columna propia: se filtra vía
// JOIN a su cabecera, igual que venta_items/compra_items.
const presupuestosColumnasOrg = db.prepare('PRAGMA table_info(presupuestos)').all();
if (!presupuestosColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE presupuestos ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
const facturasColumnasOrg = db.prepare('PRAGMA table_info(facturas)').all();
if (!facturasColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE facturas ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// idx_facturas_numeracion pasa a incluir organizacion_id: cada organización
// es un negocio con su propio CUIT (CLAUDE.md §28/§33), así que no comparte
// correlativo fiscal con otra. Reemplaza la versión anterior (creada más
// arriba, sin esta columna) dropeándola y recreándola — a diferencia de un
// CHECK sobre una columna (CLAUDE.md §34), un índice no necesita reconstruir
// la tabla completa. Se hace acá, recién después de que la columna existe.
const indiceNumeracionActual = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_facturas_numeracion'")
  .get();
if (indiceNumeracionActual && !indiceNumeracionActual.sql.includes('organizacion_id')) {
  db.exec('DROP INDEX idx_facturas_numeracion');
  db.exec(
    'CREATE UNIQUE INDEX idx_facturas_numeracion ON facturas(organizacion_id, punto_venta, tipo, letra, numero)'
  );
}

// devoluciones.organizacion_id / devoluciones_proveedor.organizacion_id:
// siguiente lote del mismo patrón (Etapa A, CLAUDE.md §28). Ninguna de las
// dos suma índice nuevo: no tienen numeración correlativa propia como
// facturas.
const devolucionesColumnasOrg = db.prepare('PRAGMA table_info(devoluciones)').all();
if (!devolucionesColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE devoluciones ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
const devolucionesProveedorColumnasOrg = db.prepare('PRAGMA table_info(devoluciones_proveedor)').all();
if (!devolucionesProveedorColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE devoluciones_proveedor ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// gastos.organizacion_id: siguiente lote del mismo patrón (Etapa A,
// CLAUDE.md §28).
const gastosColumnasOrg = db.prepare('PRAGMA table_info(gastos)').all();
if (!gastosColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE gastos ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// movimientos_stock.organizacion_id / transferencias.organizacion_id:
// siguiente lote del mismo patrón (Etapa A, CLAUDE.md §28). Ninguna de las
// dos toca un CHECK, así que alcanza el ALTER TABLE aditivo de siempre — no
// hace falta el rebuild completo que sí necesitaron los cambios de §5/§19
// más arriba en este archivo.
const movimientosStockColumnasOrg = db.prepare('PRAGMA table_info(movimientos_stock)').all();
if (!movimientosStockColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE movimientos_stock ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
const transferenciasColumnasOrg = db.prepare('PRAGMA table_info(transferencias)').all();
if (!transferenciasColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE transferencias ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// asistente_mensajes.organizacion_id: junto con auditoria.organizacion_id
// (que vive más abajo, después de los rebuilds de esa tabla) cierra el gap
// de lectura más grande que quedaba abierto de la Etapa A (CLAUDE.md §28) —
// eran las dos únicas tablas de datos de negocio sin columna de
// organización. No toca un CHECK, así que alcanza el ALTER aditivo de
// siempre.
const asistenteMensajesColumnasOrg = db.prepare('PRAGMA table_info(asistente_mensajes)').all();
if (!asistenteMensajesColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE asistente_mensajes ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// compra_items.costo_real_unitario (y movimientos_stock.costo_unitario, más
// arriba): costo con el envío prorrateado. Nullable porque las filas viejas se
// cargaron cuando no existía el concepto de costo de envío — para esas,
// el costo real era exactamente el precio unitario.
const compraItemsColumnas = db.prepare('PRAGMA table_info(compra_items)').all();
if (!compraItemsColumnas.some((col) => col.name === 'costo_real_unitario')) {
  db.exec('ALTER TABLE compra_items ADD COLUMN costo_real_unitario REAL');
  db.exec('UPDATE compra_items SET costo_real_unitario = precio_unitario');
}

// clientes: campos de CRM agregados después de que la tabla ya existía.
// Todos nullable: los clientes creados automáticamente desde una venta
// solo tienen nombre, y el resto se completa desde su ficha.
const clientesColumnas = db.prepare('PRAGMA table_info(clientes)').all();
for (const columna of ['direccion', 'documento', 'notas']) {
  if (!clientesColumnas.some((col) => col.name === columna)) {
    db.exec(`ALTER TABLE clientes ADD COLUMN ${columna} TEXT`);
  }
}

// clientes.lista_precio_id: la lista de precios habitual de ese cliente
// (CLAUDE.md §18). Nullable, y NULL significa "la predeterminada" en vez
// de copiar el id de la predeterminada acá: si el día de mañana cambia
// cuál lista es la predeterminada, los clientes sin lista propia deben
// seguirla sola, no quedar pegados a la que era predeterminada cuando se
// cargaron.
if (!clientesColumnas.some((col) => col.name === 'lista_precio_id')) {
  db.exec('ALTER TABLE clientes ADD COLUMN lista_precio_id INTEGER REFERENCES listas_precios(id)');
}

// clientes.condicion_pago / proveedores.condicion_pago: el plazo de pago
// habitual de esa entidad ("30 días", "contado"), propuesto solo por
// Venta/Compra al elegirla (mismo criterio que lista_precio_id arriba). NULL
// significa "no tiene un plazo habitual definido" — a propósito SIN backfill
// para las entidades existentes: no sabemos qué plazo usaban de verdad, y
// dejarlas en NULL en vez de en 'contado' conserva la diferencia entre
// "nunca se definió" y "se definió que es de contado". Sus operaciones
// siguen arrancando en Contado como hasta ahora hasta que alguien cargue el
// plazo.
if (!clientesColumnas.some((col) => col.name === 'condicion_pago')) {
  db.exec('ALTER TABLE clientes ADD COLUMN condicion_pago TEXT');
}

// ventas.lista_precio_id / presupuestos.lista_precio_id: con qué lista se
// hizo la operación (trazabilidad, CLAUDE.md §8 y §22) — explica por qué
// esa venta tuvo esos precios y habilita reportar por canal más adelante.
// Nullable por el mismo motivo que en clientes: las ventas/presupuestos ya
// registrados no tienen lista, y NULL ahí también se interpreta como "se
// hizo con la predeterminada de ese momento", no con una lista fija.
const ventasColumnas = db.prepare('PRAGMA table_info(ventas)').all();
if (!ventasColumnas.some((col) => col.name === 'lista_precio_id')) {
  db.exec('ALTER TABLE ventas ADD COLUMN lista_precio_id INTEGER REFERENCES listas_precios(id)');
}
const presupuestosColumnas = db.prepare('PRAGMA table_info(presupuestos)').all();
if (!presupuestosColumnas.some((col) => col.name === 'lista_precio_id')) {
  db.exec('ALTER TABLE presupuestos ADD COLUMN lista_precio_id INTEGER REFERENCES listas_precios(id)');
}

// proveedores: mismos campos de contacto que clientes, agregados cuando la
// tabla ya existía. Todos nullable, porque los proveedores creados
// automáticamente desde una compra solo tienen nombre.
const proveedoresColumnas = db.prepare('PRAGMA table_info(proveedores)').all();
for (const columna of ['direccion', 'documento', 'notas']) {
  if (!proveedoresColumnas.some((col) => col.name === columna)) {
    db.exec(`ALTER TABLE proveedores ADD COLUMN ${columna} TEXT`);
  }
}

// proveedores.condicion_pago: mismo campo y mismo criterio que
// clientes.condicion_pago de arriba, del lado de la deuda con el proveedor.
if (!proveedoresColumnas.some((col) => col.name === 'condicion_pago')) {
  db.exec('ALTER TABLE proveedores ADD COLUMN condicion_pago TEXT');
}

// movimientos_tesoreria: origen / concepto / transferencia_id (ver
// schema.sql). El DEFAULT 'origen' es 'cobro', así que después de agregarlo
// hay que corregir las filas de pagos: se reconocen porque ya tienen
// pago_id, o sea que el dato para el backfill ya estaba en la tabla.
const movimientosTesoreriaColumnas = db.prepare('PRAGMA table_info(movimientos_tesoreria)').all();
if (!movimientosTesoreriaColumnas.some((col) => col.name === 'origen')) {
  db.exec(
    "ALTER TABLE movimientos_tesoreria ADD COLUMN origen TEXT NOT NULL DEFAULT 'cobro' " +
      "CHECK (origen IN ('cobro', 'pago', 'manual', 'transferencia'))"
  );
  db.exec("UPDATE movimientos_tesoreria SET origen = 'pago' WHERE pago_id IS NOT NULL");
}
if (!movimientosTesoreriaColumnas.some((col) => col.name === 'concepto')) {
  db.exec('ALTER TABLE movimientos_tesoreria ADD COLUMN concepto TEXT');
}
if (!movimientosTesoreriaColumnas.some((col) => col.name === 'transferencia_id')) {
  db.exec('ALTER TABLE movimientos_tesoreria ADD COLUMN transferencia_id INTEGER');
}

// Un gasto genera un egreso de tesorería, así que origen necesita admitir
// 'gasto'. SQLite no deja modificar un CHECK con ALTER TABLE, así que hay
// que reconstruir la tabla — mismo procedimiento que se usó más arriba
// para agregar 'borrador' a compras.
// Es seguro: los id se preservan tal cual y ninguna tabla referencia a
// movimientos_tesoreria con FK, así que no hay referencias que romper.
// Sí hay que tirar la vista saldo_tesoreria antes de empezar: SQLite
// valida las vistas existentes durante el ALTER TABLE ... RENAME, y una
// vista que apunta a la tabla recién borrada hace fallar la operación
// entera. Se recrea unas líneas más abajo, con la misma definición.
// Se aprovecha la misma pasada para agregar gasto_id, en vez de un ALTER
// aparte. `gastos` ya existe en este punto porque schema.sql se ejecutó al
// principio del archivo.
const movimientosTesoreriaSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_tesoreria'")
  .get();
if (movimientosTesoreriaSql && !movimientosTesoreriaSql.sql.includes("'gasto'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS saldo_tesoreria');
    db.exec(`
      CREATE TABLE movimientos_tesoreria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
        tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'egreso')),
        importe REAL NOT NULL,
        fecha TEXT NOT NULL DEFAULT (date('now')),
        cobro_id INTEGER REFERENCES cobros(id),
        pago_id INTEGER REFERENCES pagos(id),
        origen TEXT NOT NULL DEFAULT 'cobro'
          CHECK (origen IN ('cobro', 'pago', 'manual', 'transferencia', 'gasto')),
        concepto TEXT,
        transferencia_id INTEGER,
        gasto_id INTEGER REFERENCES gastos(id)
      )
    `);
    db.exec(`
      INSERT INTO movimientos_tesoreria_nueva
             (id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id)
      SELECT  id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id
        FROM movimientos_tesoreria
    `);
    db.exec('DROP TABLE movimientos_tesoreria');
    db.exec('ALTER TABLE movimientos_tesoreria_nueva RENAME TO movimientos_tesoreria');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// movimientos_tesoreria: agregar 'devolucion' al CHECK de origen y la
// columna devolucion_id — mismo motivo y mismo procedimiento que el
// rebuild de arriba que agregó 'gasto'. saldo_tesoreria se tira antes del
// RENAME y se recrea más abajo en este archivo (no en schema.sql, ver el
// comentario de esa vista), así que acá solo hace falta el DROP.
const movimientosTesoreriaSql2 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_tesoreria'")
  .get();
if (movimientosTesoreriaSql2 && !movimientosTesoreriaSql2.sql.includes("'devolucion'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS saldo_tesoreria');
    db.exec(`
      CREATE TABLE movimientos_tesoreria_nueva2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cuenta_tesoreria_id INTEGER NOT NULL REFERENCES cuentas_tesoreria(id),
        tipo TEXT NOT NULL CHECK (tipo IN ('ingreso', 'egreso')),
        importe REAL NOT NULL,
        fecha TEXT NOT NULL DEFAULT (date('now')),
        cobro_id INTEGER REFERENCES cobros(id),
        pago_id INTEGER REFERENCES pagos(id),
        origen TEXT NOT NULL DEFAULT 'cobro'
          CHECK (origen IN ('cobro', 'pago', 'manual', 'transferencia', 'gasto', 'devolucion')),
        concepto TEXT,
        transferencia_id INTEGER,
        gasto_id INTEGER REFERENCES gastos(id),
        devolucion_id INTEGER REFERENCES devoluciones(id)
      )
    `);
    db.exec(`
      INSERT INTO movimientos_tesoreria_nueva2
             (id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id, gasto_id)
      SELECT  id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id, gasto_id
        FROM movimientos_tesoreria
    `);
    db.exec('DROP TABLE movimientos_tesoreria');
    db.exec('ALTER TABLE movimientos_tesoreria_nueva2 RENAME TO movimientos_tesoreria');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// movimientos_tesoreria: agregar 'devolucion_proveedor' al CHECK de origen
// y la columna devolucion_proveedor_id — mismo motivo y procedimiento que
// el rebuild de arriba que agregó 'devolucion'. saldo_tesoreria se tira
// antes del RENAME y se recrea más abajo en este archivo.
const movimientosTesoreriaSql3 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_tesoreria'")
  .get();
if (movimientosTesoreriaSql3 && !movimientosTesoreriaSql3.sql.includes("'devolucion_proveedor'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP VIEW IF EXISTS saldo_tesoreria');
    db.exec(`
      CREATE TABLE movimientos_tesoreria_nueva3 (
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
        devolucion_proveedor_id INTEGER REFERENCES devoluciones_proveedor(id)
      )
    `);
    db.exec(`
      INSERT INTO movimientos_tesoreria_nueva3
             (id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id, gasto_id, devolucion_id)
      SELECT  id, cuenta_tesoreria_id, tipo, importe, fecha, cobro_id, pago_id, origen, concepto, transferencia_id, gasto_id, devolucion_id
        FROM movimientos_tesoreria
    `);
    db.exec('DROP TABLE movimientos_tesoreria');
    db.exec('ALTER TABLE movimientos_tesoreria_nueva3 RENAME TO movimientos_tesoreria');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// movimientos_tesoreria.organizacion_id: mismo patrón (Etapa A, CLAUDE.md
// §28). A diferencia de cobros/pagos/movimientos_cc_*, necesita columna
// propia porque hay orígenes ('manual', 'transferencia') sin venta/compra/
// gasto del que derivar la organización por join. Va después de los tres
// rebuilds de arriba y no junto al resto de la Etapa A: sus cuerpos no traen
// esta columna, así que en una base vieja la borraban (ver el comentario del
// rebuild de compras).
const movimientosTesoreriaColumnasOrg = db.prepare('PRAGMA table_info(movimientos_tesoreria)').all();
if (!movimientosTesoreriaColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE movimientos_tesoreria ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}

// La vista del saldo de tesorería va acá y no en schema.sql a propósito:
// schema.sql se ejecuta al principio de este archivo, cuando en una base
// existente todavía no se agregó cuentas_tesoreria.saldo_inicial, así que
// ahí la vista fallaría al referenciar esa columna.
// LEFT JOIN para que una cuenta recién creada, sin movimientos, igual
// aparezca con su saldo inicial en vez de desaparecer del listado.
db.exec(`
  CREATE VIEW IF NOT EXISTS saldo_tesoreria AS
  SELECT cuentas_tesoreria.id AS cuenta_tesoreria_id,
         cuentas_tesoreria.saldo_inicial + COALESCE(SUM(
           CASE movimientos_tesoreria.tipo
             WHEN 'ingreso' THEN movimientos_tesoreria.importe
             ELSE -movimientos_tesoreria.importe
           END
         ), 0) AS saldo
    FROM cuentas_tesoreria
    LEFT JOIN movimientos_tesoreria
           ON movimientos_tesoreria.cuenta_tesoreria_id = cuentas_tesoreria.id
   GROUP BY cuentas_tesoreria.id
`);

// auditoria: agregar 'usuario' al CHECK de entidad y la columna
// usuario_id obliga a reconstruir la tabla (SQLite no permite modificar
// un CHECK con ALTER TABLE) — mismo procedimiento que los rebuilds de
// movimientos_stock/compras/movimientos_tesoreria más arriba. A
// diferencia de esos, acá no hay ninguna vista que apunte a auditoria
// (no hace falta DROP VIEW antes del rename), pero SÍ hay dos índices
// propios (idx_auditoria_fecha, idx_auditoria_entidad) que el DROP TABLE
// se lleva puestos y que schema.sql ya no vuelve a crear en este arranque
// (corrió al principio del archivo, antes de este bloque) — hay que
// recrearlos a mano dentro de la misma transacción o quedan perdidos en
// silencio. Es una reconstrucción sin datos que preservar: la tabla
// auditoria se agregó recién en la etapa anterior y todavía no tiene
// ninguna fila en la base real, pero igual se hace con el mismo cuidado
// que si tuviera.
const auditoriaSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auditoria'")
  .get();
if (auditoriaSql && !auditoriaSql.sql.includes("'usuario'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE auditoria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL DEFAULT 'operador'
          CHECK (actor IN ('operador', 'asistente', 'sistema')),
        accion TEXT NOT NULL
          CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar')),
        entidad TEXT NOT NULL
          CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                             'factura','cobro','pago','gasto','producto','cliente','proveedor',
                             'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario')),
        entidad_id INTEGER,
        usuario_id INTEGER REFERENCES usuarios(id),
        valor_anterior TEXT,
        valor_nuevo TEXT,
        operacion_tipo TEXT,
        operacion_id INTEGER,
        detalle TEXT
      )
    `);
    db.exec(`
      INSERT INTO auditoria_nueva
             (id, fecha, actor, accion, entidad, entidad_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle)
      SELECT  id, fecha, actor, accion, entidad, entidad_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle
        FROM auditoria
    `);
    db.exec('DROP TABLE auditoria');
    db.exec('ALTER TABLE auditoria_nueva RENAME TO auditoria');
    db.exec('CREATE INDEX idx_auditoria_fecha ON auditoria(fecha DESC, id DESC)');
    db.exec('CREATE INDEX idx_auditoria_entidad ON auditoria(entidad, entidad_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Datos del negocio para el membrete de los comprobantes impresos. Aditivas y
// nullable, mismo criterio que facturas.venta_id/devolucion_id más arriba: una
// base que ya existía las gana vacías y el negocio las completa desde
// Configuración. Ninguna fila se reescribe. Se chequea columna por columna
// (y no "si falta una, agregar todas") para que el bloque sea idempotente
// incluso si una corrida anterior se cortó a la mitad.
const organizacionesColumnas = db.prepare('PRAGMA table_info(organizaciones)').all();
for (const columna of ['documento', 'direccion', 'telefono', 'email', 'condicion_iva', 'pie_comprobante']) {
  if (!organizacionesColumnas.some((col) => col.name === columna)) {
    db.exec(`ALTER TABLE organizaciones ADD COLUMN ${columna} TEXT`);
  }
}

// Segundo rebuild de auditoria: sumar 'organizacion' al CHECK de entidad, para
// poder auditar quién cambió los datos del negocio. Cambiar el CUIT que sale
// impreso en TODOS los comprobantes no puede pasar sin dejar rastro (§22), y
// reusar otra entidad para esquivar el rebuild sería mentir en el registro que
// existe justamente para no mentir.
//
// Mismo procedimiento que el rebuild de arriba, con una diferencia que importa:
// a esta altura la tabla YA TIENE FILAS y ya tiene usuario_id, así que el
// INSERT..SELECT copia también esa columna. Los id se preservan explícitamente
// (una fila de auditoría se referencia por id) y los dos índices se recrean a
// mano: el DROP TABLE se los lleva y schema.sql ya corrió al principio del
// archivo, así que nadie más los va a volver a crear en este arranque.
const auditoriaSql2 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auditoria'")
  .get();
if (auditoriaSql2 && !auditoriaSql2.sql.includes("'organizacion'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE auditoria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL DEFAULT 'operador'
          CHECK (actor IN ('operador', 'asistente', 'sistema')),
        accion TEXT NOT NULL
          CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar')),
        entidad TEXT NOT NULL
          CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                             'factura','cobro','pago','gasto','producto','cliente','proveedor',
                             'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario',
                             'organizacion')),
        entidad_id INTEGER,
        usuario_id INTEGER REFERENCES usuarios(id),
        valor_anterior TEXT,
        valor_nuevo TEXT,
        operacion_tipo TEXT,
        operacion_id INTEGER,
        detalle TEXT
      )
    `);
    db.exec(`
      INSERT INTO auditoria_nueva
             (id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle)
      SELECT  id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle
        FROM auditoria
    `);
    db.exec('DROP TABLE auditoria');
    db.exec('ALTER TABLE auditoria_nueva RENAME TO auditoria');
    db.exec('CREATE INDEX idx_auditoria_fecha ON auditoria(fecha DESC, id DESC)');
    db.exec('CREATE INDEX idx_auditoria_entidad ON auditoria(entidad, entidad_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Tercer rebuild de auditoria: sumar 'lista_precio' al CHECK de entidad, para
// poder auditar altas/ediciones de listas de precios (CLAUDE.md §18) con el
// mismo registro central que el resto de los maestros. Mismo procedimiento
// que los dos rebuilds de arriba: los índices se recrean a mano porque el
// DROP TABLE se los lleva y schema.sql ya corrió al principio del archivo.
const auditoriaSql3 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auditoria'")
  .get();
if (auditoriaSql3 && !auditoriaSql3.sql.includes("'lista_precio'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE auditoria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL DEFAULT 'operador'
          CHECK (actor IN ('operador', 'asistente', 'sistema')),
        accion TEXT NOT NULL
          CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar')),
        entidad TEXT NOT NULL
          CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                             'factura','cobro','pago','gasto','producto','cliente','proveedor',
                             'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario',
                             'organizacion','lista_precio')),
        entidad_id INTEGER,
        usuario_id INTEGER REFERENCES usuarios(id),
        valor_anterior TEXT,
        valor_nuevo TEXT,
        operacion_tipo TEXT,
        operacion_id INTEGER,
        detalle TEXT
      )
    `);
    db.exec(`
      INSERT INTO auditoria_nueva
             (id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle)
      SELECT  id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle
        FROM auditoria
    `);
    db.exec('DROP TABLE auditoria');
    db.exec('ALTER TABLE auditoria_nueva RENAME TO auditoria');
    db.exec('CREATE INDEX idx_auditoria_fecha ON auditoria(fecha DESC, id DESC)');
    db.exec('CREATE INDEX idx_auditoria_entidad ON auditoria(entidad, entidad_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Cuarto rebuild de auditoria: sumar 'deposito' y 'transferencia' al CHECK
// de entidad, para poder auditar altas/ediciones de depósitos y
// transferencias (CLAUDE.md §19) con el mismo registro central que el
// resto de los maestros y operaciones. Mismo procedimiento que los tres
// rebuilds de arriba.
const auditoriaSql4 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auditoria'")
  .get();
if (auditoriaSql4 && !auditoriaSql4.sql.includes("'deposito'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE auditoria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL DEFAULT 'operador'
          CHECK (actor IN ('operador', 'asistente', 'sistema')),
        accion TEXT NOT NULL
          CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar')),
        entidad TEXT NOT NULL
          CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                             'factura','cobro','pago','gasto','producto','cliente','proveedor',
                             'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario',
                             'organizacion','lista_precio','deposito','transferencia')),
        entidad_id INTEGER,
        usuario_id INTEGER REFERENCES usuarios(id),
        valor_anterior TEXT,
        valor_nuevo TEXT,
        operacion_tipo TEXT,
        operacion_id INTEGER,
        detalle TEXT
      )
    `);
    db.exec(`
      INSERT INTO auditoria_nueva
             (id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle)
      SELECT  id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle
        FROM auditoria
    `);
    db.exec('DROP TABLE auditoria');
    db.exec('ALTER TABLE auditoria_nueva RENAME TO auditoria');
    db.exec('CREATE INDEX idx_auditoria_fecha ON auditoria(fecha DESC, id DESC)');
    db.exec('CREATE INDEX idx_auditoria_entidad ON auditoria(entidad, entidad_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Quinto rebuild de auditoria: sumar 'login', 'logout' y 'login_fallido' al
// CHECK de accion, para poder auditar el ingreso y la salida de sesión
// (CLAUDE.md §22 y la auditoría de permisos por rol). Hasta acá el login no
// dejaba ningún rastro. Mismo procedimiento que los cuatro rebuilds de
// arriba, esta vez sobre accion en vez de entidad.
const auditoriaSql5 = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auditoria'")
  .get();
if (auditoriaSql5 && !auditoriaSql5.sql.includes("'login'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE auditoria_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL DEFAULT 'operador'
          CHECK (actor IN ('operador', 'asistente', 'sistema')),
        accion TEXT NOT NULL
          CHECK (accion IN ('crear', 'editar', 'anular', 'restaurar', 'cambiar_estado', 'confirmar',
                            'login', 'logout', 'login_fallido')),
        entidad TEXT NOT NULL
          CHECK (entidad IN ('venta','compra','presupuesto','devolucion','devolucion_proveedor',
                             'factura','cobro','pago','gasto','producto','cliente','proveedor',
                             'stock','tesoreria','categoria','categoria_gasto','cuenta_tesoreria','usuario',
                             'organizacion','lista_precio','deposito','transferencia')),
        entidad_id INTEGER,
        usuario_id INTEGER REFERENCES usuarios(id),
        valor_anterior TEXT,
        valor_nuevo TEXT,
        operacion_tipo TEXT,
        operacion_id INTEGER,
        detalle TEXT
      )
    `);
    db.exec(`
      INSERT INTO auditoria_nueva
             (id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle)
      SELECT  id, fecha, actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle
        FROM auditoria
    `);
    db.exec('DROP TABLE auditoria');
    db.exec('ALTER TABLE auditoria_nueva RENAME TO auditoria');
    db.exec('CREATE INDEX idx_auditoria_fecha ON auditoria(fecha DESC, id DESC)');
    db.exec('CREATE INDEX idx_auditoria_entidad ON auditoria(entidad, entidad_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// auditoria.organizacion_id (Etapa A, CLAUDE.md §28, ver
// asistente_mensajes.organizacion_id más arriba). Va después de los cinco
// rebuilds de auditoria y no junto al resto de la Etapa A: sus cuerpos no
// traen esta columna, así que la borraban — en una base vieja, y también en
// una nueva mientras el CHECK de entidad de schema.sql estuvo atrasado
// respecto del último rebuild (el primer arranque reventaba en el backfill
// con "no such column: organizacion_id").
const auditoriaColumnasOrg = db.prepare('PRAGMA table_info(auditoria)').all();
if (!auditoriaColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE auditoria ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
  // Backfill de una sola vez, acá adentro y no en el array compartido de más
  // abajo (que corre en cada arranque): auditoria es la única tabla con un
  // NULL legítimo, el login_fallido de un usuario que no existe (ver
  // schema.sql). En el array, cada reinicio se lo atribuía a la primera
  // empresa y su admin veía lo que había tecleado cualquiera.
  db.prepare(
    `UPDATE auditoria SET organizacion_id = ?
      WHERE organizacion_id IS NULL
        AND NOT (accion = 'login_fallido' AND usuario_id IS NULL)`
  ).run(primeraOrganizacionId);
}
// Repara las bases que ya arrancaron con auditoria en el backfill compartido
// (copias de desarrollo de la Etapa A). Re-ejecutable: una vez en NULL, el
// WHERE ya no las encuentra.
db.exec(
  `UPDATE auditoria SET organizacion_id = NULL
    WHERE accion = 'login_fallido' AND usuario_id IS NULL AND organizacion_id IS NOT NULL`
);
// idx_auditoria_org_fecha, el índice que en la práctica reemplaza a
// idx_auditoria_fecha una vez que GET /api/auditoria filtra por
// organización: se crea acá, fuera del `if` de arriba y no en schema.sql
// (mismo criterio que idx_facturas_numeracion), porque tiene que cubrir
// tanto la instalación fresca (donde la columna ya viene en el CREATE
// TABLE y el ALTER de arriba no llega a correr) como la que se acaba de
// migrar. Por la misma razón que el ALTER, va después de los rebuilds: un
// DROP TABLE se lleva sus índices.
db.exec('CREATE INDEX IF NOT EXISTS idx_auditoria_org_fecha ON auditoria(organizacion_id, fecha DESC, id DESC)');

// Variantes de producto (Talle/Color/etc.): variante_id se agrega como
// columna nullable adicional en las tablas de ítems y en movimientos_stock.
// producto_id sigue siendo siempre el producto padre en todos lados; NULL en
// variante_id significa "este ítem es del producto en general, sin
// variante", que es exactamente lo que ya pasa hoy sin ningún cambio de
// dato. Es un ALTER simple (no rebuild) porque la columna es nullable, sin
// default ni CHECK — el mismo caso que productos.categoria_id.
for (const tabla of [
  'movimientos_stock',
  'venta_items',
  'compra_items',
  'devolucion_items',
  'devolucion_proveedor_items',
  'presupuesto_items'
]) {
  const columnas = db.prepare(`PRAGMA table_info(${tabla})`).all();
  if (!columnas.some((col) => col.name === 'variante_id')) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN variante_id INTEGER REFERENCES producto_variantes(id)`);
  }
}

// Equivalentes de stock_actual/stock_por_deposito, pero a nivel variante.
// Viven acá (no en schema.sql) por el mismo motivo que stock_por_deposito:
// en una base existente, movimientos_stock.variante_id recién existe
// después del ALTER de arriba, así que declarar la vista en schema.sql
// rompería el primer arranque sobre una base vieja con "no such column".
db.exec('DROP VIEW IF EXISTS stock_variante_actual');
db.exec(`
  CREATE VIEW stock_variante_actual AS
  SELECT producto_id, variante_id,
         SUM(CASE tipo WHEN 'entrada' THEN cantidad WHEN 'salida' THEN -cantidad ELSE cantidad END) AS cantidad
  FROM movimientos_stock
  WHERE variante_id IS NOT NULL
  GROUP BY producto_id, variante_id
`);
db.exec('DROP VIEW IF EXISTS stock_variante_por_deposito');
db.exec(`
  CREATE VIEW stock_variante_por_deposito AS
  SELECT producto_id, variante_id, deposito_id,
         SUM(CASE tipo WHEN 'entrada' THEN cantidad WHEN 'salida' THEN -cantidad ELSE cantidad END) AS cantidad
  FROM movimientos_stock
  WHERE variante_id IS NOT NULL
  GROUP BY producto_id, variante_id, deposito_id
`);

// Limpieza de sesiones vencidas al bootear, sin cron ni timer: con
// `--watch` esto corre en cada reinicio del proceso, que alcanza para un
// sistema de este tamaño.
db.exec("DELETE FROM sesiones WHERE expira <= datetime('now')");

export function withTransaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Auditoría central (CLAUDE.md §22). Un INSERT pelado, SIN BEGIN/COMMIT
// propio a propósito: withTransaction no es reentrante (db.exec('BEGIN')
// dentro de una transacción ya abierta tira error), así que este helper
// se llama SIEMPRE desde adentro de un withTransaction ya en curso, como
// última línea antes del return. Al no abrir su propia transacción,
// hereda la de quien lo llama: si la operación falla después, el
// ROLLBACK se lleva la fila de auditoría con todo lo demás (§23).
//
// No envuelve withTransaction en sí (un wrapper automático no puede
// saber qué entidad/id se tocó: la mitad de los 33 call sites no
// devuelven nada, y el id de un alta recién existe DESPUÉS de correr la
// función) — por eso se llama explícitamente en cada punto, con el id ya
// en mano.
export function registrarAuditoria({
  accion,
  entidad,
  entidad_id = null,
  actor = 'operador',
  usuario_id = null,
  valor_anterior = null,
  valor_nuevo = null,
  operacion_tipo = null,
  operacion_id = null,
  detalle = null,
  // Nullable a propósito (Etapa A, CLAUDE.md §28): el único caso sin
  // organización deducible es login_fallido con un usuario que no existe
  // (ver server.js), donde no hay a quién atribuirle la empresa. NULL deja
  // esa fila invisible en GET /api/auditoria para todas las empresas, en
  // vez de mezclarla con una al azar.
  organizacion_id = null,
  // En una caja vinculada (hist. §199), el empleado que atendía: usuario_id
  // es entonces la cuenta de la caja.
  empleado_id = null
}) {
  db.prepare(
    `INSERT INTO auditoria
       (actor, accion, entidad, entidad_id, usuario_id, valor_anterior, valor_nuevo, operacion_tipo, operacion_id, detalle, organizacion_id, empleado_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actor,
    accion,
    entidad,
    entidad_id,
    usuario_id,
    valor_anterior,
    valor_nuevo,
    operacion_tipo,
    operacion_id,
    detalle,
    organizacion_id,
    empleado_id
  );
}

// Backfill de organizacion_id en las tablas que la sumaron por ALTER TABLE
// (ver más arriba): recién acá corrieron todos esos ALTER. Los cinco
// catálogos no están en la lista porque la traen NOT NULL desde su rebuild,
// al principio del archivo, y auditoria tampoco porque tiene su propio
// backfill junto a su ALTER. Re-ejecutable, solo toca filas que todavía no
// tienen organización asignada. Desde el rebuild de abajo (hist. §64) las 14
// son NOT NULL y esto solo encuentra filas en el primer arranque de una
// base anterior: ninguna fila nueva puede quedar sin empresa y terminar
// atribuida a la primera.
for (const tabla of [
  'productos',
  'clientes',
  'proveedores',
  'ventas',
  'compras',
  'presupuestos',
  'facturas',
  'devoluciones',
  'devoluciones_proveedor',
  'gastos',
  'movimientos_stock',
  'transferencias',
  'movimientos_tesoreria',
  'asistente_mensajes',
]) {
  db.exec(
    `UPDATE ${tabla} SET organizacion_id = (SELECT id FROM organizaciones ORDER BY id LIMIT 1)
      WHERE organizacion_id IS NULL`
  );
}

// producto_variantes.organizacion_id (hist. §64, ver schema.sql): la de su
// producto, que el backfill de arriba ya completó. Re-ejecutable, solo toca
// variantes en NULL.
const variantesColumnasOrg = db.prepare('PRAGMA table_info(producto_variantes)').all();
if (!variantesColumnasOrg.some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE producto_variantes ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
db.exec(
  `UPDATE producto_variantes
      SET organizacion_id = (SELECT organizacion_id FROM productos WHERE productos.id = producto_variantes.producto_id)
    WHERE organizacion_id IS NULL`
);

// organizacion_id NOT NULL (hist. §64, cierre de la Etapa A, CLAUDE.md §28)
// en las 14 tablas que la sumaron nullable por ALTER y en producto_variantes.
// En la misma pasada, productos y producto_variantes pierden el UNIQUE
// global de sku (pasa a ser por empresa, índices de abajo) y la variante
// suma la FK compuesta que la ata a la empresa de su producto. auditoria
// queda afuera a propósito: su NULL de login_fallido es legítimo.
// A diferencia de los rebuilds de más arriba, el cuerpo no es una foto
// escrita a mano: se parte del CREATE TABLE que la tabla tiene hoy en
// sqlite_master y se cambia solo eso. Si el texto esperado no aparece
// exactamente una vez, el arranque se corta en vez de adivinar. Así no se
// pierde ninguna columna sumada por ALTER (la trampa de hist. §48), y los
// índices y triggers de la tabla se recrean con su SQL original. Las
// vistas se tiran todas y se recrean en su orden de creación: SQLite las
// valida en el RENAME.
// Va después de los backfills: si quedara una fila en NULL, el INSERT..SELECT
// falla y el ROLLBACK deja la base como estaba (mejor no arrancar que
// inventar de qué empresa es una fila). sqlite_sequence se conserva: el
// INSERT..SELECT la dejaría en el id más alto que queda, y el id de una fila
// borrada se volvería a usar.
const ORGANIZACION_NULLABLE = /organizacion_id\s+INTEGER\s+REFERENCES\s+organizaciones\s*\(\s*id\s*\)/gi;
const ORGANIZACION_NOT_NULL = /organizacion_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+organizaciones\s*\(\s*id\s*\)/gi;
const SKU_UNICO_GLOBAL = /\bsku\s+TEXT\s+UNIQUE\b/gi;
const FK_VARIANTE_EMPRESA = 'FOREIGN KEY (producto_id, organizacion_id) REFERENCES productos(id, organizacion_id)';
const cuantas = (sql, regex) => (sql.match(regex) ?? []).length;

function definicionConEmpresaObligatoria(tabla, sql) {
  let nueva = sql;
  if (cuantas(nueva, ORGANIZACION_NULLABLE) === 1) {
    nueva = nueva.replace(ORGANIZACION_NULLABLE, 'organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id)');
  }
  if (cuantas(nueva, ORGANIZACION_NULLABLE) || cuantas(nueva, ORGANIZACION_NOT_NULL) !== 1) {
    throw new Error(`${tabla}: no se reconoce su organizacion_id para pasarla a NOT NULL`);
  }
  if (tabla === 'productos' || tabla === 'producto_variantes') {
    if (cuantas(nueva, SKU_UNICO_GLOBAL) > 1) throw new Error(`${tabla}: más de un "sku TEXT UNIQUE"`);
    nueva = nueva.replace(SKU_UNICO_GLOBAL, 'sku TEXT');
  }
  if (tabla === 'producto_variantes' && !nueva.includes(FK_VARIANTE_EMPRESA)) {
    nueva = nueva.replace(/\)\s*$/, `,\n  ${FK_VARIANTE_EMPRESA}\n)`);
  }
  return nueva;
}

const EMPRESA_OBLIGATORIA = [
  // productos antes que producto_variantes: la FK compuesta de la variante
  // necesita idx_productos_id_org, que vuelve con el rebuild de productos.
  'productos',
  'producto_variantes',
  'clientes',
  'proveedores',
  'ventas',
  'compras',
  'presupuestos',
  'facturas',
  'devoluciones',
  'devoluciones_proveedor',
  'gastos',
  'movimientos_stock',
  'transferencias',
  'movimientos_tesoreria',
  'asistente_mensajes'
];
const rebuildsEmpresa = EMPRESA_OBLIGATORIA.map((tabla) => {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabla);
  return { tabla, actual: sql, nueva: definicionConEmpresaObligatoria(tabla, sql) };
}).filter(({ actual, nueva }) => actual !== nueva);
if (rebuildsEmpresa.length) {
  const vistas = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY rowid").all();
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const { name } of vistas) {
      db.exec(`DROP VIEW ${name}`);
    }
    for (const { tabla, nueva } of rebuildsEmpresa) {
      const crear = nueva.replace(/^CREATE TABLE\s+("?)\w+\1/, `CREATE TABLE ${tabla}_nueva`);
      if (!crear.startsWith(`CREATE TABLE ${tabla}_nueva`)) {
        throw new Error(`${tabla}: no se reconoce el encabezado de su CREATE TABLE`);
      }
      const dependientes = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? AND sql IS NOT NULL ORDER BY rowid"
        )
        .all(tabla);
      const columnas = db
        .prepare(`PRAGMA table_info(${tabla})`)
        .all()
        .map((col) => col.name)
        .join(', ');
      const secuencia = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(tabla);
      db.exec(crear);
      db.exec(`INSERT INTO ${tabla}_nueva (${columnas}) SELECT ${columnas} FROM ${tabla}`);
      db.exec(`DROP TABLE ${tabla}`);
      db.exec(`ALTER TABLE ${tabla}_nueva RENAME TO ${tabla}`);
      for (const { sql } of dependientes) {
        db.exec(sql);
      }
      // El INSERT..SELECT deja la fila en el id más alto que sobrevive, y
      // en una tabla vacía la crea en 0 aunque antes no estuviera.
      db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(tabla);
      if (secuencia) {
        db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tabla, secuencia.seq);
      }
    }
    for (const { sql } of vistas) {
      db.exec(sql);
    }
    const huerfanas = rebuildsEmpresa.flatMap(({ tabla }) => db.prepare(`PRAGMA foreign_key_check(${tabla})`).all());
    if (huerfanas.length) {
      throw new Error(`organizacion_id NOT NULL: ${huerfanas.length} fila(s) con FK rota, ej. ${JSON.stringify(huerfanas[0])}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}
// SKU único por empresa (ver schema.sql, comentario de productos). Después
// del rebuild y no en schema.sql: en una base vieja, organizacion_id todavía
// no existe cuando corre ese archivo. Un SKU NULL se puede repetir.
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_org_sku ON productos(organizacion_id, sku)');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_variantes_org_sku ON producto_variantes(organizacion_id, sku)');

// ventas.turno_caja_id (hist. §67, ver schema.sql): nullable, las ventas
// anteriores no son de ningún turno. Después del rebuild de arriba, la regla
// de todo ALTER nuevo. El índice es para el resumen de cada turno, que filtra
// por esta columna.
const ventasColumnasTurno = db.prepare('PRAGMA table_info(ventas)').all();
if (!ventasColumnasTurno.some((col) => col.name === 'turno_caja_id')) {
  db.exec('ALTER TABLE ventas ADD COLUMN turno_caja_id INTEGER REFERENCES turnos_caja(id)');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_ventas_turno_caja ON ventas(turno_caja_id) WHERE turno_caja_id IS NOT NULL');

// Unidad y tipo de producto, tipo de negocio y módulos (CLAUDE.md §4, §29; ver
// schema.sql). Aditivos y con default: los productos que ya existen quedan
// "por unidad" y con stock, y las empresas, como comercio general con los
// módulos de su preset. Después de los rebuilds de arriba, como todo ALTER.
const productosColumnasUnidad = db.prepare('PRAGMA table_info(productos)').all();
if (!productosColumnasUnidad.some((col) => col.name === 'unidad')) {
  db.exec("ALTER TABLE productos ADD COLUMN unidad TEXT NOT NULL DEFAULT 'unidad'");
}
if (!productosColumnasUnidad.some((col) => col.name === 'tipo')) {
  db.exec("ALTER TABLE productos ADD COLUMN tipo TEXT NOT NULL DEFAULT 'producto'");
}
// Descripción y duración estimada (en minutos) de un servicio (hist. §78, ver
// schema.sql): nullable, los productos que ya existen quedan sin ninguna.
for (const columna of ['descripcion TEXT', 'duracion_minutos INTEGER']) {
  if (!productosColumnasUnidad.some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE productos ADD COLUMN ${columna}`);
  }
}
// IVA, primer paso de la etapa C (hist. §112): la alícuota del producto y la
// condición del cliente. Los productos que ya existen quedan en 21 % (lo que
// tiene casi todo); los clientes, sin condición (= consumidor final).
if (!productosColumnasUnidad.some((col) => col.name === 'alicuota_iva')) {
  db.exec("ALTER TABLE productos ADD COLUMN alicuota_iva TEXT NOT NULL DEFAULT '21'");
}
if (!db.prepare('PRAGMA table_info(clientes)').all().some((col) => col.name === 'condicion_iva')) {
  db.exec('ALTER TABLE clientes ADD COLUMN condicion_iva TEXT');
}
// IVA, segundo paso (hist. §113): cada renglón de venta y de presupuesto
// guarda su alícuota y su IVA, y la factura el IVA de su total. Sin backfill:
// lo anterior se hizo sin discriminar IVA (alícuota NULL, IVA 0), y así quedó.
for (const tabla of ['venta_items', 'presupuesto_items']) {
  const columnas = db.prepare(`PRAGMA table_info(${tabla})`).all();
  if (!columnas.some((col) => col.name === 'alicuota_iva')) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN alicuota_iva TEXT`);
  }
  if (!columnas.some((col) => col.name === 'iva')) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN iva REAL NOT NULL DEFAULT 0`);
  }
}
if (!db.prepare('PRAGMA table_info(facturas)').all().some((col) => col.name === 'iva')) {
  db.exec('ALTER TABLE facturas ADD COLUMN iva REAL NOT NULL DEFAULT 0');
}
// IVA, tercer paso (hist. §114): la condición del proveedor, el comprobante
// que dio en cada compra (letra y número) y el IVA de cada renglón comprado.
// Sin backfill, como §113: lo anterior queda sin letra (no se discriminó).
if (!db.prepare('PRAGMA table_info(proveedores)').all().some((col) => col.name === 'condicion_iva')) {
  db.exec('ALTER TABLE proveedores ADD COLUMN condicion_iva TEXT');
}
const comprasColumnasIva = db.prepare('PRAGMA table_info(compras)').all();
for (const columna of ['comprobante_letra', 'comprobante_numero']) {
  if (!comprasColumnasIva.some((col) => col.name === columna)) {
    db.exec(`ALTER TABLE compras ADD COLUMN ${columna} TEXT`);
  }
}
const compraItemsColumnasIva = db.prepare('PRAGMA table_info(compra_items)').all();
if (!compraItemsColumnasIva.some((col) => col.name === 'alicuota_iva')) {
  db.exec('ALTER TABLE compra_items ADD COLUMN alicuota_iva TEXT');
}
if (!compraItemsColumnasIva.some((col) => col.name === 'iva')) {
  db.exec('ALTER TABLE compra_items ADD COLUMN iva REAL NOT NULL DEFAULT 0');
}
// Factura electrónica (etapa E): el estado en ARCA de cada comprobante y la
// configuración del negocio (ver schema.sql). Sin backfill: lo emitido hasta
// ahora queda como comprobante interno (arca_estado NULL), que es lo que fue.
const facturasColumnasArca = db.prepare('PRAGMA table_info(facturas)').all();
for (const columna of [
  'alicuota_iva TEXT',
  "arca_estado TEXT CHECK (arca_estado IN ('pendiente', 'autorizado', 'rechazado'))",
  'cae TEXT',
  'cae_vencimiento TEXT',
  'arca_ambiente TEXT',
  'arca_datos TEXT',
  'arca_error TEXT',
  // La foto del receptor y del emisor, la condición de venta y el período
  // (ver schema.sql). Sin backfill: las anteriores muestran los datos actuales.
  'receptor_nombre TEXT',
  'receptor_documento TEXT',
  'receptor_condicion_iva TEXT',
  'receptor_domicilio TEXT',
  'emisor_datos TEXT',
  'condicion_venta TEXT',
  'periodo_desde TEXT',
  'periodo_hasta TEXT',
  'vencimiento_pago TEXT',
  // A quién y cuándo se mandó por mail (hist. §186). Sin backfill: las
  // anteriores no se mandaron desde Nexo.
  'mail_enviado_a TEXT',
  'mail_enviado_en TEXT'
]) {
  if (!facturasColumnasArca.some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE facturas ADD COLUMN ${columna}`);
  }
}
const organizacionesColumnasArca = db.prepare('PRAGMA table_info(organizaciones)').all();
for (const columna of [
  'arca_punto_venta INTEGER',
  'arca_verificado TEXT',
  'razon_social TEXT',
  'ingresos_brutos TEXT',
  'inicio_actividades TEXT'
]) {
  if (!organizacionesColumnasArca.some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE organizaciones ADD COLUMN ${columna}`);
  }
}
const organizacionesColumnasRubro = db.prepare('PRAGMA table_info(organizaciones)').all();
for (const columna of ['rubro', 'modulos']) {
  if (!organizacionesColumnasRubro.some((col) => col.name === columna)) {
    db.exec(`ALTER TABLE organizaciones ADD COLUMN ${columna} TEXT`);
  }
}
// Plan de Nexo (hist. §98, ver schema.sql). Los negocios que ya existían antes
// de los planes (las bases reales y la demo) quedan en Pro sin vencimiento:
// nunca se les frena nada que ya hacían. Solo en el arranque que suma la
// columna, así un negocio nuevo nace en Gratis aunque se repita la migración.
if (!organizacionesColumnasRubro.some((col) => col.name === 'plan')) {
  db.exec(`
    ALTER TABLE organizaciones ADD COLUMN plan TEXT NOT NULL DEFAULT 'gratis';
    ALTER TABLE organizaciones ADD COLUMN plan_vence TEXT;
    UPDATE organizaciones SET plan = 'pro', plan_vence = NULL;
  `);
}
// Los módulos de cada empresa quedan guardados (hist. §88): NULL era "los del
// tipo", y cambiar el tipo prendía y apagaba secciones solo. Sin cambio de
// esquema: cada NULL pasa a los módulos que esa empresa ve hoy, los del preset
// de su tipo. Re-ejecutable: solo toca las que siguen en NULL.
const completarModulos = db.prepare('UPDATE organizaciones SET modulos = ? WHERE id = ? AND modulos IS NULL');
for (const { id, rubro } of db.prepare('SELECT id, rubro FROM organizaciones WHERE modulos IS NULL').all()) {
  completarModulos.run(modulosDelPreset(rubro), id);
}
// Las consultas (hist. §89) son un módulo nuevo: a cada empresa que ya existía
// se le prende si su tipo lo trae, como si hubiera nacido con él. Solo en el
// arranque que crea las tablas (crmYaExistia), así un admin que lo apaga no lo
// vuelve a ver prendido. Sin cambio de esquema.
if (!crmYaExistia) {
  for (const { id, rubro, modulos } of db.prepare('SELECT id, rubro, modulos FROM organizaciones').all()) {
    const actuales = (modulos ?? '').split(' ').filter(Boolean);
    if (actuales.includes('crm') || !modulosDelPreset(rubro).split(' ').includes('crm')) continue;
    const conCrm = MODULOS.filter((m) => m === 'crm' || actuales.includes(m));
    const desconocidos = actuales.filter((m) => !MODULOS.includes(m));
    db.prepare('UPDATE organizaciones SET modulos = ? WHERE id = ?').run([...conCrm, ...desconocidos].join(' '), id);
  }
}

// La condición fiscal del negocio pasó de texto libre a una lista fija
// (hist. §73, CONDICIONES_IVA en server.js). Sin cambio de esquema: el texto
// que se reconoce pasa a su clave y el que no, queda como estaba hasta que el
// admin elija uno de la lista en Configuración. Re-ejecutable: lo que ya es
// clave no matchea ningún patrón distinto del suyo.
db.exec(`
  UPDATE organizaciones SET condicion_iva = 'responsable_inscripto'
   WHERE LOWER(condicion_iva) LIKE '%inscript%' AND LOWER(condicion_iva) NOT LIKE '%no inscript%'
     AND condicion_iva <> 'responsable_inscripto';
  UPDATE organizaciones SET condicion_iva = 'monotributo'
   WHERE LOWER(condicion_iva) LIKE '%monotrib%' AND condicion_iva <> 'monotributo';
  UPDATE organizaciones SET condicion_iva = 'exento'
   WHERE LOWER(condicion_iva) LIKE '%exent%' AND condicion_iva <> 'exento';
`);

// Socios con varias duraciones por plan, varios planes por socio y descuentos
// (hist. §75). La primera versión del módulo (hist. §74) guardaba una sola
// duración en planes_socio y un solo plan en socios. Si la base todavía tiene
// esa forma, pasa a la nueva sin perder nada, en una transacción:
// - cada plan conserva su id, y su duración pasa a ser su primera opción, con
//   el precio de su servicio; una duración vieja que solo quedó en alguna
//   cuota entra pausada, con el precio que se cobró;
// - cada socio conserva su id, y su plan pasa a ser una inscripción con ese
//   mismo id (activo pasa a activa);
// - cada cuota conserva su id y su venta, cuelga de esa inscripción y guarda
//   como precio de lista el que se cobró (no había descuentos);
// - ingresos_socio no cambia.
// Las tablas nuevas ya las creó schema.sql al principio de este archivo; las
// tres que cambian se reconstruyen con su definición de schema.sql, así no hay
// una segunda copia que se pueda desincronizar.
if (db.prepare('PRAGMA table_info(planes_socio)').all().some((col) => col.name === 'duracion_meses')) {
  const definicion = (tabla) => {
    const encontrada = new RegExp(`CREATE TABLE IF NOT EXISTS ${tabla} \\(([\\s\\S]*?)\\n\\);`).exec(schemaSql);
    if (!encontrada) throw new Error(`schema.sql no tiene la tabla ${tabla}`);
    return encontrada[1];
  };
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      INSERT INTO planes_socio_opciones (plan_id, meses, precio, activo)
      SELECT planes_socio.id, planes_socio.duracion_meses, productos.precio_venta, 1
        FROM planes_socio JOIN productos ON productos.id = planes_socio.producto_id;
      INSERT INTO planes_socio_opciones (plan_id, meses, precio, activo)
      SELECT DISTINCT cuotas_socio.plan_id, cuotas_socio.meses,
             (SELECT venta_items.precio_unitario FROM cuotas_socio anterior
                JOIN venta_items ON venta_items.venta_id = anterior.venta_id
               WHERE anterior.plan_id = cuotas_socio.plan_id AND anterior.meses = cuotas_socio.meses
               ORDER BY anterior.desde DESC LIMIT 1),
             0
        FROM cuotas_socio
       WHERE NOT EXISTS (SELECT 1 FROM planes_socio_opciones
                          WHERE planes_socio_opciones.plan_id = cuotas_socio.plan_id
                            AND planes_socio_opciones.meses = cuotas_socio.meses);
      INSERT INTO inscripciones_socio (id, socio_id, plan_id, opcion_id, fecha_alta, ciclo_desde, cobrar_desde, estado, fecha_baja)
      SELECT socios.id, socios.id, socios.plan_id,
             (SELECT planes_socio_opciones.id FROM planes_socio_opciones
                JOIN planes_socio ON planes_socio.id = planes_socio_opciones.plan_id
               WHERE planes_socio_opciones.plan_id = socios.plan_id
                 AND planes_socio_opciones.meses = planes_socio.duracion_meses),
             socios.fecha_alta, socios.ciclo_desde, socios.cobrar_desde,
             CASE socios.estado WHEN 'baja' THEN 'baja' ELSE 'activa' END, socios.fecha_baja
        FROM socios;
    `);
    db.exec(`CREATE TABLE cuotas_socio_nueva (${definicion('cuotas_socio')})`);
    db.exec(`
      INSERT INTO cuotas_socio_nueva (id, inscripcion_id, opcion_id, venta_id, desde, hasta, meses, precio_lista, descuento_pct, descuento_id)
      SELECT cuotas_socio.id, cuotas_socio.socio_id,
             (SELECT planes_socio_opciones.id FROM planes_socio_opciones
               WHERE planes_socio_opciones.plan_id = cuotas_socio.plan_id
                 AND planes_socio_opciones.meses = cuotas_socio.meses),
             cuotas_socio.venta_id, cuotas_socio.desde, cuotas_socio.hasta, cuotas_socio.meses,
             COALESCE((SELECT venta_items.precio_unitario FROM venta_items
                        WHERE venta_items.venta_id = cuotas_socio.venta_id ORDER BY venta_items.id LIMIT 1), 0),
             0, NULL
        FROM cuotas_socio;
      DROP TABLE cuotas_socio;
      ALTER TABLE cuotas_socio_nueva RENAME TO cuotas_socio;
    `);
    db.exec(`CREATE TABLE socios_nueva (${definicion('socios')})`);
    db.exec(`
      INSERT INTO socios_nueva (id, cliente_id, numero, fecha_alta, descuento_id, organizacion_id)
      SELECT id, cliente_id, numero, fecha_alta, NULL, organizacion_id FROM socios;
      DROP TABLE socios;
      ALTER TABLE socios_nueva RENAME TO socios;
    `);
    db.exec(`CREATE TABLE planes_socio_nueva (${definicion('planes_socio')})`);
    db.exec(`
      INSERT INTO planes_socio_nueva (id, producto_id, organizacion_id)
      SELECT id, producto_id, organizacion_id FROM planes_socio;
      DROP TABLE planes_socio;
      ALTER TABLE planes_socio_nueva RENAME TO planes_socio;
    `);
    const huerfanas = ['planes_socio', 'planes_socio_opciones', 'socios', 'inscripciones_socio', 'cuotas_socio', 'ingresos_socio'].flatMap(
      (tabla) => db.prepare(`PRAGMA foreign_key_check(${tabla})`).all()
    );
    if (huerfanas.length) {
      throw new Error(`socios: ${huerfanas.length} fila(s) con FK rota, ej. ${JSON.stringify(huerfanas[0])}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Varios negocios por cuenta (CLAUDE.md §28, hist. §77). La sesión guarda el
// negocio en el que se está trabajando: las que ya estaban abiertas pasan al
// negocio de su usuario, así nadie queda afuera por la migración.
// Re-ejecutable: el UPDATE solo toca las que todavía no tienen negocio.
if (!db.prepare('PRAGMA table_info(sesiones)').all().some((col) => col.name === 'organizacion_id')) {
  db.exec('ALTER TABLE sesiones ADD COLUMN organizacion_id INTEGER REFERENCES organizaciones(id)');
}
db.exec(`
  UPDATE sesiones
     SET organizacion_id = (SELECT organizacion_id FROM usuarios WHERE usuarios.id = sesiones.usuario_id)
   WHERE organizacion_id IS NULL
`);

// El rol y la baja pasan de usuarios a usuario_organizaciones (que ya creó
// schema.sql): cada usuario queda en el negocio que tenía, con su rol, su baja
// y sus fechas. Después rol y activo se borran de usuarios, porque serían una
// segunda fuente del rol, y una baja en un negocio no puede tocar el acceso a
// otro. DROP COLUMN (SQL estándar, SQLite 3.35+) en vez de reconstruir la
// tabla: ninguna vista, índice ni trigger usa esas columnas, cada CHECK es de
// su propia columna, y usuarios tiene FKs desde cuatro tablas. En una
// transacción: si algo falla, la base queda como estaba.
if (db.prepare('PRAGMA table_info(usuarios)').all().some((col) => col.name === 'rol')) {
  withTransaction(() => {
    db.exec(`
      INSERT INTO usuario_organizaciones (usuario_id, organizacion_id, rol, activo, fecha_alta, ultimo_acceso)
      SELECT id, organizacion_id, rol, activo, fecha_alta, ultimo_acceso
        FROM usuarios
       WHERE NOT EXISTS (SELECT 1 FROM usuario_organizaciones m
                          WHERE m.usuario_id = usuarios.id AND m.organizacion_id = usuarios.organizacion_id);
      ALTER TABLE usuarios DROP COLUMN rol;
      ALTER TABLE usuarios DROP COLUMN activo;
    `);
  });
}

// Mail de la cuenta (hist. §102). Nulables: las cuentas de antes no tienen y
// lo cargan al entrar. El índice único va acá y no en schema.sql, porque en
// una base vieja schema.sql corre antes de que exista la columna. Parcial:
// todas las cuentas viejas comparten el NULL.
for (const columna of ['email TEXT', 'email_verificado TEXT']) {
  if (!db.prepare('PRAGMA table_info(usuarios)').all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE usuarios ADD COLUMN ${columna}`);
  }
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_usuarios_email ON usuarios(LOWER(email)) WHERE email IS NOT NULL');

// Términos y edad (etapa 8b, Fase 3). Nulables: las cuentas de antes los
// aceptan al entrar. SQLite deja sumar una columna con CHECK por ALTER (no la
// controla contra las filas que ya hay, que quedan en NULL).
for (const columna of [
  'terminos_version TEXT',
  'terminos_aceptados TEXT',
  "edad TEXT CHECK (edad IN ('mayor', 'menor_autorizado'))"
]) {
  if (!db.prepare('PRAGMA table_info(usuarios)').all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE usuarios ADD COLUMN ${columna}`);
  }
}

// La baja (etapa 8b, Fase 4, hist. §109): cuándo se pidió la del negocio y
// cuándo se borraron sus datos, y cuándo se dio de baja una cuenta. Nulables:
// NULL es que sigue activo.
for (const [tabla, columna] of [
  ['organizaciones', 'baja_pedida TEXT'],
  ['organizaciones', 'baja_hecha TEXT'],
  ['usuarios', 'baja TEXT']
]) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna}`);
  }
}

// "Probar sin registrarse": un negocio de ejemplo (backend/negocios-de-ejemplo.js)
// lleva su clave en `ejemplo`, y en `ejemplo_vence` cuándo se borra desde que
// alguien lo tomó. Nulables: NULL en `ejemplo` es un negocio de verdad, y un
// ejemplo sin vencimiento está en la reserva, esperando a quien lo pruebe.
for (const columna of ['ejemplo TEXT', 'ejemplo_vence TEXT']) {
  if (!db.prepare('PRAGMA table_info(organizaciones)').all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE organizaciones ADD COLUMN ${columna}`);
  }
}

// El plan es de la cuenta, no del negocio (hist. §168): `propietario_id` es la
// cuenta que creó el negocio y la que lo paga. Todos los negocios de un mismo
// propietario comparten plan y vencimiento (server.js, aplicarPlanALaCuenta);
// las columnas `plan` y `plan_vence` de cada negocio siguen siendo las que se
// leen, y se mantienen iguales entre los de una cuenta. Nulable: un negocio sin
// propietario (los de ejemplo) cuenta como su propia cuenta. El relleno toma al
// primer admin que tuvo cada negocio, y se puede volver a correr.
if (!db.prepare('PRAGMA table_info(organizaciones)').all().some((col) => col.name === 'propietario_id')) {
  db.exec('ALTER TABLE organizaciones ADD COLUMN propietario_id INTEGER REFERENCES usuarios(id)');
}
db.exec(`
  UPDATE organizaciones
     SET propietario_id = (
       SELECT usuario_id FROM usuario_organizaciones pertenencia
        WHERE pertenencia.organizacion_id = organizaciones.id AND pertenencia.rol = 'admin'
        ORDER BY pertenencia.fecha_alta, pertenencia.usuario_id LIMIT 1)
   WHERE propietario_id IS NULL AND ejemplo IS NULL
`);

// El asistente registra devoluciones (hist. §119): asistente_mensajes.
// operacion_tipo suma 'devolucion' a su CHECK, que SQLite no deja cambiar sin
// reconstruir la tabla (CLAUDE.md §34). Mismo método que el rebuild de
// organizacion_id NOT NULL de más arriba: se parte del CREATE TABLE que la
// tabla tiene hoy y se cambia solo el CHECK (si el texto no aparece una vez
// exacta, el arranque se corta en vez de adivinar); los ids, los índices y
// sqlite_sequence se conservan, todo en una transacción. Nada referencia a
// esta tabla por FK. Re-ejecutable: con el CHECK nuevo no hace nada.
const CHECK_OPERACION_VIEJO = /CHECK\s*\(\s*operacion_tipo\s+IN\s*\(\s*'venta',\s*'compra',\s*'gasto'\s*\)\s*\)/gi;
const CHECK_OPERACION_NUEVO = "CHECK (operacion_tipo IN ('venta', 'compra', 'gasto', 'devolucion'))";
const mensajesSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'asistente_mensajes'").get().sql;
if (!mensajesSql.includes("'devolucion'")) {
  if (cuantas(mensajesSql, CHECK_OPERACION_VIEJO) !== 1) {
    throw new Error('asistente_mensajes: no se reconoce el CHECK de operacion_tipo para sumarle devolucion');
  }
  const crear = mensajesSql
    .replace(CHECK_OPERACION_VIEJO, CHECK_OPERACION_NUEVO)
    .replace(/^CREATE TABLE\s+("?)\w+\1/, 'CREATE TABLE asistente_mensajes_nueva');
  const dependientes = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'asistente_mensajes' AND sql IS NOT NULL ORDER BY rowid"
    )
    .all();
  const columnas = db
    .prepare('PRAGMA table_info(asistente_mensajes)')
    .all()
    .map((col) => col.name)
    .join(', ');
  const secuencia = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'asistente_mensajes'").get();
  const vistas = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY rowid").all();
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const { name } of vistas) db.exec(`DROP VIEW ${name}`);
    db.exec(crear);
    db.exec(`INSERT INTO asistente_mensajes_nueva (${columnas}) SELECT ${columnas} FROM asistente_mensajes`);
    db.exec('DROP TABLE asistente_mensajes');
    db.exec('ALTER TABLE asistente_mensajes_nueva RENAME TO asistente_mensajes');
    for (const { sql } of dependientes) db.exec(sql);
    db.exec("DELETE FROM sqlite_sequence WHERE name = 'asistente_mensajes'");
    if (secuencia) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('asistente_mensajes', ?)").run(secuencia.seq);
    for (const { sql } of vistas) db.exec(sql);
    const huerfanas = db.prepare('PRAGMA foreign_key_check(asistente_mensajes)').all();
    if (huerfanas.length) throw new Error(`asistente_mensajes: ${huerfanas.length} fila(s) con FK rota`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Carga inicial (handoff 8c): empezar con un negocio que ya existe. Aditivas
// y nulables (o con default), sin backfill: lo que ya está cargado no es de
// antes de Nexo, y los negocios de antes quedan sin respuesta a la pregunta
// del alta (ver schema.sql).
for (const [tabla, columna] of [
  ['organizaciones', 'ya_funcionaba INTEGER'],
  ['ventas', 'carga_inicial INTEGER NOT NULL DEFAULT 0'],
  ['ventas', 'saldo_inicial REAL'],
  ['compras', 'saldo_inicial REAL']
]) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna}`);
  }
}

// Producción básica (Etapa J): el movimiento de una producción la referencia.
// Aditiva y nula para todo lo de antes.
if (!db.prepare('PRAGMA table_info(movimientos_stock)').all().some((col) => col.name === 'produccion_id')) {
  db.exec('ALTER TABLE movimientos_stock ADD COLUMN produccion_id INTEGER REFERENCES producciones(id)');
}

// Código de barras del producto y de la variante (ver schema.sql): aditiva y
// nula, sin backfill (el que hoy lo tiene cargado como SKU sigue entrando por
// el SKU). Único por empresa en cada tabla, como el SKU; entre las dos tablas
// lo controla server.js.
for (const tabla of ['productos', 'producto_variantes']) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((col) => col.name === 'codigo_barras')) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN codigo_barras TEXT`);
  }
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_org_codigo_barras ON productos(organizacion_id, codigo_barras)');
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_producto_variantes_org_codigo_barras ON producto_variantes(organizacion_id, codigo_barras)'
);

// Etiquetas de balanza (hist. §132, ver schema.sql): el PLU del producto y el
// formato de la etiqueta del negocio. Aditivas y nulas, sin backfill.
if (!db.prepare('PRAGMA table_info(productos)').all().some((col) => col.name === 'plu')) {
  db.exec('ALTER TABLE productos ADD COLUMN plu INTEGER');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_org_plu ON productos(organizacion_id, plu)');
if (!db.prepare('PRAGMA table_info(organizaciones)').all().some((col) => col.name === 'balanza_formato')) {
  db.exec('ALTER TABLE organizaciones ADD COLUMN balanza_formato TEXT');
}

// La marca del negocio y la foto de perfil (hist. §212, ver schema.sql).
// Aditivas y nulas, sin backfill: sin logo ni color, todo sigue como estaba.
// La imagen va última, después de su tipo y su versión.
for (const [tabla, columna] of [
  ['organizaciones', 'color_marca TEXT'],
  ['organizaciones', 'logo_tipo TEXT'],
  ['organizaciones', 'logo_version TEXT'],
  ['organizaciones', 'logo BLOB'],
  ['usuarios', 'foto_tipo TEXT'],
  ['usuarios', 'foto_version TEXT'],
  ['usuarios', 'foto BLOB']
]) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna}`);
  }
}

// Ofertas con vigencia (hist. §133, ver schema.sql): las tablas nuevas las
// crea schema.sql; acá, la oferta y el precio de lista de cada renglón de
// venta. Aditivas y nulas, sin backfill: una venta de antes no tuvo oferta.
const columnasVentaItems = db.prepare('PRAGMA table_info(venta_items)').all();
if (!columnasVentaItems.some((col) => col.name === 'oferta_id')) {
  db.exec('ALTER TABLE venta_items ADD COLUMN oferta_id INTEGER REFERENCES ofertas(id)');
}
if (!columnasVentaItems.some((col) => col.name === 'precio_lista')) {
  db.exec('ALTER TABLE venta_items ADD COLUMN precio_lista REAL');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_venta_items_oferta ON venta_items(oferta_id) WHERE oferta_id IS NOT NULL');

// Medios de cobro (hist. §171, ver schema.sql): las tablas nuevas las crea
// schema.sql; acá, con qué medio y en cuántas cuotas se hizo cada cobro.
// Aditivas y nulas. `cobrosSinMedio` es true solo en el arranque que suma la
// columna: después de sembrar los medios, a cada cobro de antes se le deduce
// el suyo (más abajo), una vez.
let cobrosSinMedio = false;
const columnasCobros = db.prepare('PRAGMA table_info(cobros)').all();
if (!columnasCobros.some((col) => col.name === 'medio_cobro_id')) {
  db.exec('ALTER TABLE cobros ADD COLUMN medio_cobro_id INTEGER REFERENCES medios_cobro(id)');
  cobrosSinMedio = true;
}
if (!columnasCobros.some((col) => col.name === 'cuotas')) {
  db.exec('ALTER TABLE cobros ADD COLUMN cuotas INTEGER');
}

// Por dónde entró cada venta, y el módulo "Venta online" (hist. §128, ver
// schema.sql). Aditiva y nula. Solo en el arranque que suma la columna, así
// es re-ejecutable y un admin que apaga el módulo no lo vuelve a ver prendido:
// - el canal de lo que ya se sabe: la venta de una tienda conectada es de esa
//   tienda, y la del punto de venta, del local; el resto queda sin indicar;
// - el módulo: a cada negocio que ya existía se le prende solo si ya conectó
//   una tienda, así nadie pierde lo que usa. A diferencia de las consultas
//   (hist. §89), no por su tipo: un comercio que ya terminó los primeros pasos
//   volvería a ver la guía con "Conectá tu tienda" pendiente. Lo prende en
//   Funciones cuando quiera vender online.
if (!db.prepare('PRAGMA table_info(ventas)').all().some((col) => col.name === 'canal')) {
  db.exec('BEGIN');
  try {
    db.exec('ALTER TABLE ventas ADD COLUMN canal TEXT');
    db.exec(`
      UPDATE ventas SET canal = (
        SELECT integraciones.plataforma FROM integracion_pedidos
          JOIN integraciones ON integraciones.id = integracion_pedidos.integracion_id
         WHERE integracion_pedidos.venta_id = ventas.id)
       WHERE EXISTS (SELECT 1 FROM integracion_pedidos WHERE integracion_pedidos.venta_id = ventas.id);
      UPDATE ventas SET canal = 'local' WHERE canal IS NULL AND turno_caja_id IS NOT NULL;
    `);
    const conTienda = db.prepare('SELECT 1 FROM integraciones WHERE organizacion_id = ?');
    for (const { id, modulos } of db.prepare('SELECT id, modulos FROM organizaciones').all()) {
      const actuales = (modulos ?? '').split(' ').filter(Boolean);
      if (actuales.includes('canales') || !conTienda.get(id)) continue;
      const conCanales = MODULOS.filter((m) => m === 'canales' || actuales.includes(m));
      const desconocidos = actuales.filter((m) => !MODULOS.includes(m));
      db.prepare('UPDATE organizaciones SET modulos = ? WHERE id = ?').run([...conCanales, ...desconocidos].join(' '), id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// movimientos_stock.origen suma valores dos veces:
// - 'stock_inicial' (handoff 8c): lo que había en cada depósito al empezar con
//   Nexo, con su costo;
// - 'produccion' y 'consumo' (Etapa J): lo que mueve una producción, y lo que
//   se gasta al vender sin venderse (packaging, la segunda parte).
// Mismo método que el rebuild de asistente_mensajes de arriba (CLAUDE.md
// §34): se parte del CREATE TABLE que la tabla tiene hoy, se cambia solo el
// CHECK (si el texto no aparece una vez exacta, el arranque se corta en vez de
// adivinar), y se conservan los ids, los índices y sqlite_sequence; las vistas
// de stock se tiran y se recrean. Nada referencia a esta tabla por FK. En una
// transacción, y re-ejecutable: con el CHECK nuevo no hace nada. Una base de
// antes de 8c pasa por los dos, en orden.
const checkDeOrigen = (valores) => {
  const lista = valores.map((v) => `'${v}'`);
  return {
    regex: new RegExp(`CHECK\\s*\\(\\s*origen\\s+IN\\s*\\(\\s*${lista.join(',\\s*')}\\s*\\)\\s*\\)`, 'gi'),
    texto: `CHECK (origen IN (${lista.join(', ')}))`
  };
};
const ORIGENES_DE_STOCK = ['venta', 'compra', 'ajuste_manual', 'devolucion', 'devolucion_proveedor', 'transferencia'];
ampliarOrigenesDeStock(ORIGENES_DE_STOCK, ['stock_inicial']);
ampliarOrigenesDeStock([...ORIGENES_DE_STOCK, 'stock_inicial'], ['produccion', 'consumo']);

function ampliarOrigenesDeStock(antes, nuevos) {
  const movimientosSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'movimientos_stock'").get().sql;
  if (movimientosSql.includes(`'${nuevos[0]}'`)) return;
  const viejo = checkDeOrigen(antes);
  if (cuantas(movimientosSql, viejo.regex) !== 1) {
    throw new Error(`movimientos_stock: no se reconoce el CHECK de origen para sumarle ${nuevos.join(' y ')}`);
  }
  const crear = movimientosSql
    .replace(viejo.regex, checkDeOrigen([...antes, ...nuevos]).texto)
    .replace(/^CREATE TABLE\s+("?)\w+\1/, 'CREATE TABLE movimientos_stock_nueva');
  const dependientes = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'movimientos_stock' AND sql IS NOT NULL ORDER BY rowid"
    )
    .all();
  const columnas = db
    .prepare('PRAGMA table_info(movimientos_stock)')
    .all()
    .map((col) => col.name)
    .join(', ');
  const secuencia = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'movimientos_stock'").get();
  const vistas = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY rowid").all();
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const { name } of vistas) db.exec(`DROP VIEW ${name}`);
    db.exec(crear);
    db.exec(`INSERT INTO movimientos_stock_nueva (${columnas}) SELECT ${columnas} FROM movimientos_stock`);
    db.exec('DROP TABLE movimientos_stock');
    db.exec('ALTER TABLE movimientos_stock_nueva RENAME TO movimientos_stock');
    for (const { sql } of dependientes) db.exec(sql);
    db.exec("DELETE FROM sqlite_sequence WHERE name = 'movimientos_stock'");
    if (secuencia) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('movimientos_stock', ?)").run(secuencia.seq);
    for (const { sql } of vistas) db.exec(sql);
    const huerfanas = db.prepare('PRAGMA foreign_key_check(movimientos_stock)').all();
    if (huerfanas.length) throw new Error(`movimientos_stock: ${huerfanas.length} fila(s) con FK rota`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Los costos de vender de una venta (hist. §129, ver schema.sql): la comisión
// de Mercado Libre y el envío que paga el negocio son gastos de esa venta.
// Aditiva y nula, sin backfill: los gastos de antes son del negocio.
if (!db.prepare('PRAGMA table_info(gastos)').all().some((col) => col.name === 'venta_id')) {
  db.exec('ALTER TABLE gastos ADD COLUMN venta_id INTEGER REFERENCES ventas(id)');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_gastos_venta ON gastos(venta_id)');

// El Resumen de cada persona (hist. §136, ver schema.sql). Aditiva y nula, sin
// backfill: NULL es el del tipo de negocio.
if (!db.prepare('PRAGMA table_info(usuario_organizaciones)').all().some((col) => col.name === 'tablero')) {
  db.exec('ALTER TABLE usuario_organizaciones ADD COLUMN tablero TEXT');
}

// El menú de cada persona (hist. §224, ver schema.sql). Igual que el tablero:
// aditiva y nula, sin backfill (NULL es el menú de siempre).
if (!db.prepare('PRAGMA table_info(usuario_organizaciones)').all().some((col) => col.name === 'menu')) {
  db.exec('ALTER TABLE usuario_organizaciones ADD COLUMN menu TEXT');
}

// Mercado Pago (hist. §130, ver schema.sql): integraciones.plataforma suma
// 'mercadopago' e integracion_log.tipo suma 'pago'. Mismo método que el
// rebuild de movimientos_stock de arriba: se cambia solo el CHECK del CREATE
// TABLE que la tabla tiene hoy (si no aparece una vez exacta, el arranque se
// corta), con los ids, los índices y sqlite_sequence. integracion_vinculos,
// integracion_pedidos, integracion_log e integracion_pagos referencian a
// integraciones por FK: con las FK apagadas el DROP no las toca, y al
// renombrar la tabla nueva vuelven a apuntar a ella; foreign_key_check lo
// confirma antes del COMMIT. Re-ejecutable: con el CHECK nuevo no hace nada.
ampliarCheck(
  'integraciones',
  /CHECK\s*\(\s*plataforma\s+IN\s*\(\s*'tiendanube',\s*'mercadolibre'\s*\)\s*\)/gi,
  "CHECK (plataforma IN ('tiendanube', 'mercadolibre', 'mercadopago'))",
  "'mercadopago'",
  ['integracion_vinculos', 'integracion_pedidos', 'integracion_log', 'integracion_pagos']
);
ampliarCheck(
  'integracion_log',
  /CHECK\s*\(\s*tipo\s+IN\s*\(\s*'conexion',\s*'desconexion',\s*'publicacion',\s*'stock',\s*'pedido',\s*'webhook'\s*\)\s*\)/gi,
  "CHECK (tipo IN ('conexion', 'desconexion', 'publicacion', 'stock', 'pedido', 'webhook', 'pago'))",
  "'pago'"
);

// El costo de los servicios (hist. §143, ver schema.sql): la mano de obra del
// servicio y la parte de mano de obra congelada en cada renglón vendido.
// Aditivas, sin backfill: NULL es sin mano de obra, y lo vendido antes queda
// con 0 (su costo ya era el que era).
for (const [tabla, columna] of [
  ['productos', 'mano_obra REAL'],
  ['productos', 'mano_obra_por TEXT'],
  ['venta_items', 'costo_mano_obra REAL NOT NULL DEFAULT 0'],
  // El ingreso que anotó el socio en la pantalla de entrada (hist. §144).
  ['ingresos_socio', 'por_pantalla INTEGER NOT NULL DEFAULT 0 CHECK (por_pantalla IN (0, 1))'],
  // La caja de Mercado Pago del QR del mostrador (hist. §147).
  ['integraciones', 'qr_caja TEXT'],
  // El descuento a mano del mostrador (hist. §175), por unidad y ya restado
  // del precio: lo vendido antes queda con 0.
  ['venta_items', 'descuento REAL NOT NULL DEFAULT 0'],
  // La sucursal de cada caja (hist. §193): las de antes, de ninguna.
  ['cuentas_tesoreria', 'sucursal_id INTEGER REFERENCES sucursales(id)'],
  // El turno en que entró cada cobro (hist. §194): los de antes, sin turno
  // (el de su venta, si fue del mostrador).
  ['cobros', 'turno_caja_id INTEGER REFERENCES turnos_caja(id)'],
  // Los accesos rápidos del mostrador de cada caja (hist. §195).
  ['cuentas_tesoreria', 'accesos_rapidos TEXT'],
  // Cajas vinculadas y empleados con PIN (hist. §199): la cuenta de la caja,
  // quién atiende en su sesión y quién quedó en cada operación. Las filas de
  // antes, sin empleado (las hizo la cuenta que dice la auditoría).
  ['usuarios', 'caja_id INTEGER REFERENCES cuentas_tesoreria(id)'],
  ['sesiones', 'empleado_id INTEGER REFERENCES empleados(id)'],
  ['auditoria', 'empleado_id INTEGER REFERENCES empleados(id)'],
  ['ventas', 'empleado_id INTEGER REFERENCES empleados(id)'],
  ['cobros', 'empleado_id INTEGER REFERENCES empleados(id)'],
  ['turnos_caja', 'abierto_empleado_id INTEGER REFERENCES empleados(id)'],
  ['turnos_caja', 'cerrado_empleado_id INTEGER REFERENCES empleados(id)'],
  // Combos de verdad (hist. §203): un precio fijo por mes, y planes que el
  // combo pide sin bajarlos. Los combos de antes: porcentaje y todos bajan.
  ['descuentos_socio', 'precio_combo REAL'],
  ['descuento_socio_planes', "rol TEXT NOT NULL DEFAULT 'baja' CHECK (rol IN ('baja', 'alguno'))"],
  // Gastos fijos (hist. §214): el gasto fijo del que salió cada gasto y la vez
  // que paga. Los de antes, de ninguno.
  ['gastos', 'gasto_fijo_id INTEGER REFERENCES gastos_fijos(id)'],
  ['gastos', 'periodo TEXT'],
  // El encuadre del logo en el menú (hist. §215): NULL, entero y centrado.
  ['organizaciones', 'logo_encuadre TEXT'],
  // En cuántas cuotas se vendió cada renglón (hist. §216): lo de antes, sin plan.
  ['venta_items', 'plan_cuotas INTEGER'],
  // Los mensajes de WhatsApp que el negocio cambió (hist. §219): NULL, los de
  // partida.
  ['organizaciones', 'mensajes_whatsapp TEXT'],
  // El programa de puntos (hist. §223): sin armar en los negocios de antes, y
  // las ventas de antes no suman (NULL).
  ['organizaciones', 'puntos_cada REAL'],
  ['organizaciones', 'puntos_vencen_meses INTEGER'],
  ['ventas', 'puntos_cada REAL'],
  ['ventas', 'puntos_vencen TEXT'],
  // Hasta cuándo pagó un socio que ya venía, antes de Nexo (hist. §227): los
  // planes de antes, NULL (lo cubierto sale solo de sus cuotas).
  ['inscripciones_socio', 'pagado_antes_hasta TEXT'],
  // El ingreso por clase (hist. §228): el empleado que también es socio, si
  // el profe del día lo marcó alguien y si el alumno se anotó solo. Lo de
  // antes: no es socio, lo dice la grilla (o se tomó desde la clase) y lo
  // anotó la clase.
  ['empleados', 'socio_id INTEGER REFERENCES socios(id)'],
  ['clase_fecha_profes', 'confirmado INTEGER NOT NULL DEFAULT 0 CHECK (confirmado IN (0, 1))'],
  ['asistencias_clase', 'por_pantalla INTEGER NOT NULL DEFAULT 0 CHECK (por_pantalla IN (0, 1))'],
  // Cómo sube cada cinturón (hist. §234): por las clases en el cinturón o por
  // tiempo. Lo de antes va por clases; sus números se pasan abajo, una vez.
  ['grados', "por TEXT NOT NULL DEFAULT 'clases' CHECK (por IN ('clases', 'tiempo'))"],
  ['grados', 'clases_cinturon INTEGER CHECK (clases_cinturon IS NULL OR clases_cinturon > 0)'],
  ['grados', 'meses_paso INTEGER CHECK (meses_paso IS NULL OR meses_paso > 0)'],
  // Un tiempo distinto para cada paso (hist. §235): NULL, el mismo para todos.
  ['grados', 'meses_pasos TEXT'],
  // Cuándo el negocio contestó "¿Cómo te cobran?" (hist. §236): NULL, todavía
  // no. Los de antes se marcan abajo, una vez.
  ['organizaciones', 'cobros_armados TEXT'],
  // El resumen del día por mail (hist. §238): nadie lo tiene prendido de antes.
  ['usuario_organizaciones', 'resumen_hora INTEGER CHECK (resumen_hora IS NULL OR resumen_hora BETWEEN 12 AND 23)'],
  ['usuario_organizaciones', 'resumen_enviado TEXT'],
  // La cuota solo el mes que vino (hist. §240): los de antes, sola cada mes.
  ['organizaciones', 'cuota_si_viene INTEGER NOT NULL DEFAULT 0 CHECK (cuota_si_viene IN (0, 1))'],
  // De qué es un saldo anterior (hist. §241): los de antes, sin decir.
  ['ventas', 'detalle TEXT']
]) {
  if (!db.prepare(`PRAGMA table_info(${tabla})`).all().some((col) => col.name === columna.split(' ')[0])) {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna}`);
  }
}
// Cada vez de un gasto fijo se anota una sola vez. Los gastos sin gasto fijo
// (NULL) no chocan entre sí, en SQLite ni en Postgres.
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_gastos_fijo_periodo ON gastos(gasto_fijo_id, periodo)');
// Un socio es un solo empleado (hist. §228).
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_empleados_socio ON empleados(socio_id) WHERE socio_id IS NOT NULL');

// Horarios y fichajes pasan de la cuenta al empleado (hist. §199): el cajero
// no tiene cuenta de Nexo. Cada cuenta que ya tenía horario o fichajes en un
// negocio pasa a ser un empleado de ese negocio, vinculado a su cuenta (sin
// PIN: lo carga el admin), y sus filas se rearman con empleado_id, los mismos
// id. Una vez: después de esto fichajes ya no tiene usuario_id.
if (db.prepare('PRAGMA table_info(fichajes)').all().some((col) => col.name === 'usuario_id')) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      INSERT INTO empleados (organizacion_id, nombre, usuario_id)
      SELECT cuentas.organizacion_id, usuarios.nombre, cuentas.usuario_id
        FROM (SELECT usuario_id, organizacion_id FROM horarios
              UNION SELECT usuario_id, organizacion_id FROM fichajes) AS cuentas
        JOIN usuarios ON usuarios.id = cuentas.usuario_id
       WHERE NOT EXISTS (SELECT 1 FROM empleados e
                          WHERE e.usuario_id = cuentas.usuario_id AND e.organizacion_id = cuentas.organizacion_id);
      CREATE TABLE horarios_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empleado_id INTEGER NOT NULL REFERENCES empleados(id),
        organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
        dia_semana INTEGER NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
        desde TEXT NOT NULL,
        hasta TEXT NOT NULL,
        CHECK (hasta > desde)
      );
      INSERT INTO horarios_nueva (id, empleado_id, organizacion_id, dia_semana, desde, hasta)
      SELECT h.id, e.id, h.organizacion_id, h.dia_semana, h.desde, h.hasta
        FROM horarios h JOIN empleados e ON e.usuario_id = h.usuario_id AND e.organizacion_id = h.organizacion_id;
      CREATE TABLE fichajes_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empleado_id INTEGER NOT NULL REFERENCES empleados(id),
        organizacion_id INTEGER NOT NULL REFERENCES organizaciones(id),
        entrada TEXT NOT NULL,
        salida TEXT,
        corregido_por INTEGER REFERENCES usuarios(id),
        CHECK (salida IS NULL OR salida > entrada)
      );
      INSERT INTO fichajes_nueva (id, empleado_id, organizacion_id, entrada, salida, corregido_por)
      SELECT f.id, e.id, f.organizacion_id, f.entrada, f.salida, f.corregido_por
        FROM fichajes f JOIN empleados e ON e.usuario_id = f.usuario_id AND e.organizacion_id = f.organizacion_id;
    `);
    for (const tabla of ['horarios', 'fichajes']) {
      const antes = db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n;
      const despues = db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}_nueva`).get().n;
      if (antes !== despues) throw new Error(`${tabla}: ${antes - despues} fila(s) sin empleado`);
      const secuencia = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(tabla);
      db.exec(`DROP TABLE ${tabla}`);
      db.exec(`ALTER TABLE ${tabla}_nueva RENAME TO ${tabla}`);
      db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(tabla);
      if (secuencia) db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tabla, secuencia.seq);
      const huerfanas = db.prepare(`PRAGMA foreign_key_check(${tabla})`).all();
      if (huerfanas.length) throw new Error(`${tabla}: ${huerfanas.length} fila(s) con FK rota`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_fichajes_empleado_abierto ON fichajes(empleado_id) WHERE salida IS NULL');

// Las clases compartidas (hist. §202): cada horario de antes es de su
// actividad principal. Re-ejecutable: solo copia las que faltan.
db.exec(`INSERT OR IGNORE INTO clase_actividades (clase_id, actividad_id) SELECT id, actividad_id FROM clases`);

function ampliarCheck(tabla, viejo, nuevo, marca, hijas = []) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabla).sql;
  if (sql.includes(marca)) return;
  if (cuantas(sql, viejo) !== 1) throw new Error(`${tabla}: no se reconoce el CHECK para sumarle ${marca}`);
  const crear = sql.replace(viejo, nuevo).replace(/^CREATE TABLE\s+("?)\w+\1/, `CREATE TABLE ${tabla}_nueva`);
  const dependientes = db
    .prepare("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? AND sql IS NOT NULL ORDER BY rowid")
    .all(tabla);
  const columnas = db
    .prepare(`PRAGMA table_info(${tabla})`)
    .all()
    .map((col) => col.name)
    .join(', ');
  const secuencia = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(tabla);
  const vistas = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY rowid").all();
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const { name } of vistas) db.exec(`DROP VIEW ${name}`);
    db.exec(crear);
    db.exec(`INSERT INTO ${tabla}_nueva (${columnas}) SELECT ${columnas} FROM ${tabla}`);
    db.exec(`DROP TABLE ${tabla}`);
    db.exec(`ALTER TABLE ${tabla}_nueva RENAME TO ${tabla}`);
    for (const { sql: indice } of dependientes) db.exec(indice);
    db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(tabla);
    if (secuencia) db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tabla, secuencia.seq);
    for (const { sql: vista } of vistas) db.exec(vista);
    for (const t of [tabla, ...hijas]) {
      const huerfanas = db.prepare(`PRAGMA foreign_key_check(${t})`).all();
      if (huerfanas.length) throw new Error(`${t}: ${huerfanas.length} fila(s) con FK rota`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Los medios de cobro que nacen con una cuenta de tesorería (hist. §171): la
// caja ofrece "Efectivo", el banco "Débito", "Crédito" (en 1, 3 y 6 cuotas, sin
// costo hasta que el negocio lo cargue) y "Transferencia", Mercado Pago es una
// billetera, y cualquier otra cuenta se ofrece con su nombre. Nadie pierde una
// forma de cobrar que tenía: cada cuenta que no es efectivo queda con al menos
// un medio. Son un punto de partida: el negocio los cambia en Configuración.
const MEDIOS_DE_CUENTA = {
  efectivo: [{ nombre: 'Efectivo', tipo: 'efectivo' }],
  banco: [
    { nombre: 'Débito', tipo: 'debito' },
    { nombre: 'Crédito', tipo: 'credito', cuotas: [1, 3, 6] },
    { nombre: 'Transferencia', tipo: 'transferencia' }
  ],
  // Mercado Pago no es una forma de cobrar sino adónde cae la plata: se cobra
  // con Transferencia (que elige la cuenta) o con el QR (hist. §172).
  mercadopago: [{ nombre: 'Transferencia', tipo: 'transferencia' }],
  otro: [{ tipo: 'otro' }]
};

// Efectivo y Transferencia son uno solo por negocio: el efectivo va a la caja
// del turno, sin cuenta, y la transferencia elige la cuenta al cobrar. Si el
// nombre ya está tomado se le suma el de la cuenta, y si aun así choca se
// saltea. Dentro de una transacción o en el arranque.
export function crearMediosDeCuenta(cuenta, organizacionId) {
  for (const base of MEDIOS_DE_CUENTA[cuenta.tipo] ?? MEDIOS_DE_CUENTA.otro) {
    const esEfectivo = base.tipo === 'efectivo';
    const esUnico = esEfectivo || base.tipo === 'transferencia';
    if (esUnico && db.prepare('SELECT 1 FROM medios_cobro WHERE organizacion_id = ? AND tipo = ?').get(organizacionId, base.tipo)) continue;
    const libre = (nombre) => !db.prepare('SELECT 1 FROM medios_cobro WHERE organizacion_id = ? AND nombre = ?').get(organizacionId, nombre);
    const propio = base.nombre ?? cuenta.nombre;
    const nombre = [propio, `${propio} ${cuenta.nombre}`].find(libre);
    if (!nombre) continue;
    const { orden } = db.prepare('SELECT COALESCE(MAX(orden), 0) + 1 AS orden FROM medios_cobro WHERE organizacion_id = ?').get(organizacionId);
    const { lastInsertRowid } = db
      .prepare(
        'INSERT INTO medios_cobro (nombre, tipo, cuenta_tesoreria_id, orden, organizacion_id) VALUES (?, ?, ?, ?, ?)'
      )
      .run(nombre, base.tipo, esEfectivo ? null : cuenta.id, orden, organizacionId);
    for (const cuotas of base.cuotas ?? []) {
      db.prepare('INSERT INTO medio_cobro_planes (medio_cobro_id, cuotas) VALUES (?, ?)').run(lastInsertRowid, cuotas);
    }
  }
}

// Catálogos base de cada organización: el depósito y la lista de precios
// predeterminados, y la caja (la cuenta Efectivo). No son datos de
// ejemplo (los seeds de clientes/facturas/productos/proveedores de ejemplo
// que existían acá se sacaron a pedido del usuario): son infraestructura que
// el sistema necesita para operar — sin depósito predeterminado una venta sin
// depósito elegido no tiene de dónde sacar stock, sin lista predeterminada no
// hay precio de fallback (CLAUDE.md §18), y Cobros/Pagos necesitan dónde
// registrar la plata.
// Se siembra por organización y por tabla, solo si esa organización todavía
// no tiene ninguna fila. Corre en cada arranque para todas, así que una
// empresa creada a mano recibe los suyos en el próximo arranque; el alta de
// empresa de POST /api/auth/registro la llama directo, por eso se exporta. La
// lista copia el precio_venta de cada producto de esa
// organización, así que el número que el negocio ya venía usando no cambia
// ni un peso — solo pasa a vivir también como fila de producto_precios.
export function sembrarCatalogosBase(organizacionId) {
  const contar = (tabla) =>
    db.prepare(`SELECT COUNT(*) AS count FROM ${tabla} WHERE organizacion_id = ?`).get(organizacionId).count;
  if (contar('depositos') === 0) {
    db.prepare('INSERT INTO depositos (nombre, es_predeterminado, organizacion_id) VALUES (?, 1, ?)').run(
      'Depósito principal',
      organizacionId
    );
  }
  // Solo la caja (hist. §236): el banco, Mercado Pago y las formas de cobrar
  // que no son efectivo las arma el negocio en "¿Cómo te cobran?", el primer
  // paso de la guía. Hasta entonces se cobra en efectivo.
  if (contar('cuentas_tesoreria') === 0) {
    db.prepare('INSERT INTO cuentas_tesoreria (nombre, tipo, organizacion_id) VALUES (?, ?, ?)').run('Efectivo', 'efectivo', organizacionId);
  }
  // Los medios de cobro, a partir de las cuentas que tiene (hist. §171). Solo
  // si todavía no tiene ninguno: uno que el negocio borró no vuelve.
  if (contar('medios_cobro') === 0) {
    for (const cuenta of db
      .prepare('SELECT id, nombre, tipo FROM cuentas_tesoreria WHERE organizacion_id = ? ORDER BY id')
      .all(organizacionId)) {
      crearMediosDeCuenta(cuenta, organizacionId);
    }
  }
  if (contar('listas_precios') === 0) {
    const { lastInsertRowid: listaPredeterminadaId } = db
      .prepare('INSERT INTO listas_precios (nombre, es_predeterminada, organizacion_id) VALUES (?, 1, ?)')
      .run('Minorista', organizacionId);
    db.prepare(
      `INSERT INTO producto_precios (producto_id, lista_precio_id, precio)
       SELECT id, ?, precio_venta FROM productos WHERE organizacion_id = ?`
    ).run(listaPredeterminadaId, organizacionId);
  }
  // Las etapas del embudo de consultas (hist. §89), las del tipo de negocio.
  // Se siembran aunque el módulo esté apagado: así prenderlo en Funciones ya
  // trae su embudo armado.
  if (contar('crm_etapas') === 0) {
    const { rubro } = db.prepare('SELECT rubro FROM organizaciones WHERE id = ?').get(organizacionId);
    const insertEtapa = db.prepare('INSERT INTO crm_etapas (nombre, orden, organizacion_id) VALUES (?, ?, ?)');
    etapasCrmDelPreset(rubro).forEach((nombre, i) => insertEtapa.run(nombre, i + 1, organizacionId));
  }
}

// La instalación nueva adopta la organización que se sembró al arrancar, sin
// tipo todavía (POST /api/auth/registro): sus etapas nacieron con las de
// comercio y se vuelven a sembrar con las del tipo elegido. Solo si todavía
// no tiene ninguna consulta, que en ese momento nunca tiene.
export function resembrarEtapasCrm(organizacionId) {
  const { count } = db
    .prepare('SELECT COUNT(*) AS count FROM crm_oportunidades WHERE organizacion_id = ?')
    .get(organizacionId);
  if (count > 0) return;
  db.prepare('DELETE FROM crm_etapas WHERE organizacion_id = ?').run(organizacionId);
  sembrarCatalogosBase(organizacionId);
}
for (const { id } of db.prepare('SELECT id FROM organizaciones ORDER BY id').all()) {
  sembrarCatalogosBase(id);
}

// El medio "Mercado Pago" que nacía de la cuenta de ese tipo (hist. §171) no
// era una forma de cobrar sino adónde cae la plata. Una vez, a cada negocio, ese
// medio deja de ofrecerse en el mostrador:
// - si no tiene Transferencia (y el medio no tiene planes), pasa a serlo, con lo
//   que tenía cargado;
// - si ya la tiene y el medio está intacto y sin cobros, se borra;
// - en cualquier otro caso (cobró algo, tiene comisión, días o planes) se
//   pausa: no se pierde el historial ni lo que cargó, y se borra desde
//   Configuración cuando se pueda.
// La versión 1 de esta migración dejaba como estaba lo que no estaba intacto,
// y el medio seguía apareciendo: por eso la marca es 2.
if (db.prepare('PRAGMA user_version').get().user_version < 2) {
  db.exec('BEGIN');
  try {
    const sueltos = db
      .prepare(
        `SELECT m.id, m.organizacion_id, m.comision_pct, m.dias_acreditacion,
                (SELECT COUNT(*) FROM medio_cobro_planes p WHERE p.medio_cobro_id = m.id) AS planes,
                (SELECT COUNT(*) FROM cobros WHERE medio_cobro_id = m.id) AS cobros
           FROM medios_cobro m
           JOIN cuentas_tesoreria c ON c.id = m.cuenta_tesoreria_id
          WHERE m.tipo = 'billetera' AND c.tipo = 'mercadopago' AND (m.nombre = 'Mercado Pago' OR m.nombre = c.nombre)`
      )
      .all();
    for (const medio of sueltos) {
      const hay = (consulta, ...params) => db.prepare(consulta).get(...params);
      const tieneTransferencia = hay("SELECT 1 FROM medios_cobro WHERE organizacion_id = ? AND tipo = 'transferencia'", medio.organizacion_id);
      const nombreLibre = !hay("SELECT 1 FROM medios_cobro WHERE organizacion_id = ? AND nombre = 'Transferencia'", medio.organizacion_id);
      const intacto = medio.comision_pct === 0 && medio.dias_acreditacion === 0 && medio.planes === 0;
      if (!tieneTransferencia && medio.planes === 0 && nombreLibre) {
        db.prepare("UPDATE medios_cobro SET nombre = 'Transferencia', tipo = 'transferencia' WHERE id = ?").run(medio.id);
      } else if (intacto && medio.cobros === 0) {
        db.prepare('DELETE FROM medios_cobro WHERE id = ?').run(medio.id);
      } else {
        db.prepare('UPDATE medios_cobro SET activo = 0 WHERE id = ?').run(medio.id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA user_version = 2');
}

// El ingreso de socios pasó a ser una función aparte (hist. §233): a cada
// negocio con socios se le prende, como si hubiera nacido con ella. Una vez,
// así un admin que la apaga no la vuelve a ver prendida.
if (db.prepare('PRAGMA user_version').get().user_version < 3) {
  db.exec('BEGIN');
  try {
    for (const { id, modulos } of db.prepare('SELECT id, modulos FROM organizaciones').all()) {
      const actuales = (modulos ?? '').split(' ').filter(Boolean);
      if (!actuales.includes('socios') || actuales.includes('ingreso')) continue;
      const conIngreso = MODULOS.filter((m) => m === 'ingreso' || actuales.includes(m));
      const desconocidos = actuales.filter((m) => !MODULOS.includes(m));
      db.prepare('UPDATE organizaciones SET modulos = ? WHERE id = ?').run([...conIngreso, ...desconocidos].join(' '), id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA user_version = 3');
}

// Los cinturones de antes pedían clases por raya y clases para llegar al
// siguiente (hist. §230); ahora piden las clases de todo el cinturón (hist.
// §234). Una vez: las de cada cinturón son sus rayas por las de cada una, más
// las que pedía el siguiente para llegar. Los meses mínimos de antes no tienen
// dónde ir (ahora se sube por clases o por tiempo) y quedan sin usar.
if (db.prepare('PRAGMA user_version').get().user_version < 4) {
  db.exec('BEGIN');
  try {
    const todos = db
      .prepare('SELECT id, actividad_id, orden, rayas, clases_raya, clases, activo FROM grados ORDER BY actividad_id, orden, id')
      .all();
    for (const g of todos) {
      const siguiente = todos.find((s) => s.actividad_id === g.actividad_id && s.activo && s.orden > g.orden);
      const partes = [g.rayas > 0 && g.clases_raya ? g.rayas * g.clases_raya : null, siguiente?.clases ?? null].filter((n) => n != null);
      if (partes.length) {
        db.prepare('UPDATE grados SET clases_cinturon = ? WHERE id = ? AND clases_cinturon IS NULL').run(
          partes.reduce((a, b) => a + b, 0),
          g.id
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA user_version = 4');
}

// "¿Cómo te cobran?" (hist. §236): los negocios de antes nacieron con el banco,
// Mercado Pago y sus medios armados, y ese paso de la guía ya lo tienen hecho.
// Una vez. Uno que tiene solo la caja y el efectivo (el que se acaba de
// sembrar en una instalación nueva) lo contesta como cualquiera.
if (db.prepare('PRAGMA user_version').get().user_version < 5) {
  db.exec(
    `UPDATE organizaciones SET cobros_armados = datetime('now')
      WHERE cobros_armados IS NULL
        AND ((SELECT COUNT(*) FROM cuentas_tesoreria c WHERE c.organizacion_id = organizaciones.id) > 1
             OR (SELECT COUNT(*) FROM medios_cobro m WHERE m.organizacion_id = organizaciones.id) > 1)`
  );
  db.exec('PRAGMA user_version = 5');
}

// A cada cobro de antes se le deduce su medio (hist. §171): el efectivo, el de
// la cuenta si es el único que va a ella. Donde hay varios (el banco con
// débito, crédito y transferencia) no se adivina: queda sin medio. Una vez.
if (cobrosSinMedio) {
  const candidatos = `SELECT m.id FROM medios_cobro m
       JOIN cuentas_tesoreria c ON c.id = cobros.cuenta_tesoreria_id
      WHERE m.organizacion_id = c.organizacion_id AND m.activo = 1
        AND ((c.tipo = 'efectivo' AND m.tipo = 'efectivo') OR m.cuenta_tesoreria_id = c.id)`;
  db.exec(
    `UPDATE cobros SET medio_cobro_id = (SELECT MIN(id) FROM (${candidatos}))
      WHERE medio_cobro_id IS NULL AND (SELECT COUNT(*) FROM (${candidatos})) = 1`
  );
}

// Un cobro por socio y por período (hist. §208): los planes de un socio que
// empiezan el mismo día van en una sola venta, así que cuotas_socio.venta_id
// deja de ser UNIQUE. SQLite no deja sacar un UNIQUE: la tabla se reconstruye
// con su definición de schema.sql, con los mismos ids y las mismas filas, en
// una transacción. Las cuotas que ya existían no se juntan: cada una sigue con
// su venta. El índice de venta_id lo vuelve a crear indexarRelaciones().
const ventaUnicaEnCuotas = db
  .prepare("PRAGMA index_list('cuotas_socio')")
  .all()
  .some((indice) => {
    if (!indice.unique) return false;
    const columnas = db.prepare(`PRAGMA index_info("${indice.name}")`).all();
    return columnas.length === 1 && columnas[0].name === 'venta_id';
  });
if (ventaUnicaEnCuotas) {
  const definicion = /CREATE TABLE IF NOT EXISTS cuotas_socio \(([\s\S]*?)\n\);/.exec(schemaSql)?.[1];
  if (!definicion || /venta_id[^,\n]*UNIQUE/.test(definicion)) throw new Error('schema.sql: cuotas_socio no tiene la forma esperada');
  const columnas = 'id, inscripcion_id, opcion_id, venta_id, desde, hasta, meses, precio_lista, descuento_pct, descuento_id';
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    const antes = db.prepare('SELECT COUNT(*) AS n FROM cuotas_socio').get().n;
    db.exec(`CREATE TABLE cuotas_socio_nueva (${definicion})`);
    db.exec(`
      INSERT INTO cuotas_socio_nueva (${columnas}) SELECT ${columnas} FROM cuotas_socio;
      DROP TABLE cuotas_socio;
      ALTER TABLE cuotas_socio_nueva RENAME TO cuotas_socio;
    `);
    if (db.prepare('SELECT COUNT(*) AS n FROM cuotas_socio').get().n !== antes) throw new Error('cuotas_socio: se perdieron filas');
    const rotas = db.prepare('PRAGMA foreign_key_check(cuotas_socio)').all();
    if (rotas.length) throw new Error(`cuotas_socio: ${rotas.length} fila(s) con FK rota, ej. ${JSON.stringify(rotas[0])}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Un índice por cada columna de relación (FOREIGN KEY) que no tenga uno, con
// esa columna primero (hist. §161). SQLite no los crea solo, y sin ellos cada
// consulta por organizacion_id o por venta_id recorre la tabla entera, la de
// todos los negocios (la lista de ventas pasaba de 40 a 350 ms con 25 negocios
// en la base), y cada borrado revisa las tablas hijas fila por fila. Va al
// final, con todas las migraciones hechas, y mira el esquema real: una tabla
// o columna nueva con REFERENCES se indexa sola. Solo agrega índices.
function indexarRelaciones() {
  const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const { name: tabla } of tablas) {
    const indexadas = new Set(
      db
        .prepare(`PRAGMA index_list("${tabla}")`)
        .all()
        .map((indice) => db.prepare(`PRAGMA index_info("${indice.name}")`).all().find((c) => c.seqno === 0)?.name)
    );
    const clave = db.prepare(`PRAGMA table_info("${tabla}")`).all().filter((c) => c.pk > 0);
    for (const { from: columna } of db.prepare(`PRAGMA foreign_key_list("${tabla}")`).all()) {
      if (indexadas.has(columna) || (clave.length === 1 && clave[0].name === columna)) continue;
      db.exec(`CREATE INDEX IF NOT EXISTS "idx_${tabla}_${columna}" ON "${tabla}" ("${columna}")`);
      indexadas.add(columna);
    }
  }
}
indexarRelaciones();

export default db;
