// Mail de Nexo (docs/investigaciones/investigacion-login-legal.md, sección 4): verificar la
// cuenta, recuperar la contraseña y avisos de seguridad.
//
// SMTP propio sobre node:tls en vez de una librería: son unos pocos comandos
// (EHLO, AUTH, MAIL, RCPT, DATA) y el proyecto evita sumar dependencias
// (CLAUDE.md, stack técnico). Solo TLS directo (puerto 465), que es lo que
// ofrecen Gmail, Brevo y Resend; no hay STARTTLS. Pasar a un servicio con
// dominio propio es cambiar las variables NEXO_SMTP_*, no este archivo.
//
// NEXO_MAIL=stub no manda nada: guarda cada mail como JSON en NEXO_MAIL_DIR
// (por defecto, una carpeta del temporal del sistema). Es lo que usan los
// tests, igual que NEXO_INTERPRETE=stub con el asistente.
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

export class MailError extends Error {}

const ESPERA_MS = 20_000;

// Las variables se leen en cada envío y no al importar: los tests las cambian
// en el mismo proceso.
function configuracion() {
  const usuario = process.env.NEXO_SMTP_USUARIO?.trim();
  // Google muestra la contraseña de aplicación en cuatro grupos: pegada con
  // los espacios, igual tiene que andar.
  const clave = process.env.NEXO_SMTP_CLAVE?.replace(/\s+/g, '');
  if (!usuario || !clave) return null;
  return {
    usuario,
    clave,
    servidor: process.env.NEXO_SMTP_SERVIDOR?.trim() || 'smtp.gmail.com',
    puerto: Number(process.env.NEXO_SMTP_PUERTO) || 465
  };
}

export function mailConfigurado() {
  return process.env.NEXO_MAIL === 'stub' || configuracion() !== null;
}

// Sin espacios ni caracteres que cierren un encabezado o una dirección: un
// "\r\nBcc:" metido en el mail sería mandar copias a cualquiera.
const MAIL_VALIDO = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\].]+$/;

export function esMailValido(mail) {
  return typeof mail === 'string' && mail.length <= 254 && MAIL_VALIDO.test(mail);
}

// Un encabezado con acentos va como "encoded-word" (RFC 2047), partido en
// trozos de caracteres enteros para no cortar una letra de UTF-8 al medio.
function encabezado(texto) {
  if (/^[\x20-\x7e]*$/.test(texto)) return texto;
  const trozos = [];
  let actual = '';
  for (const caracter of texto) {
    if (Buffer.byteLength(actual + caracter) > 45) {
      trozos.push(actual);
      actual = '';
    }
    actual += caracter;
  }
  trozos.push(actual);
  return trozos.map((t) => `=?UTF-8?B?${Buffer.from(t).toString('base64')}?=`).join('\r\n ');
}

// En base64 el cuerpo no tiene líneas largas ni empieza nunca con un punto.
function base64EnLineas(contenido) {
  return (Buffer.isBuffer(contenido) ? contenido : Buffer.from(contenido, 'utf8'))
    .toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
}

// "Lola vía Nexo" en el From de un mail que se manda en nombre de un negocio
// desde la casilla de Nexo; "Lola" a secas desde la del negocio (su Gmail,
// hist. §187). Sin comillas ni saltos: el nombre lo escribió el negocio.
function remitente(nombre, de, viaNexo) {
  const limpio = String(nombre ?? '').replace(/[\r\n"\\<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!limpio) return `Nexo <${de}>`;
  const visible = viaNexo ? `${limpio} vía Nexo` : limpio;
  return /^[\x20-\x7e]*$/.test(visible) ? `"${visible}" <${de}>` : `${encabezado(visible)} <${de}>`;
}

// El nombre de un adjunto: solo letras sin acento, números, punto, guion y
// guion bajo (los que arma nombreArchivoPdf), para no tener que codificarlo.
function nombreAdjunto(nombre) {
  return String(nombre ?? '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'adjunto';
}

// `adjuntos`: [{ nombre, tipo, contenido }], con el contenido en un Buffer.
// `nombre` es el del negocio en cuyo nombre sale el mail, y `responderA`, su
// mail: el cliente que contesta le escribe al negocio, no a Nexo.
export function armarMensaje({ de, nombre, viaNexo = true, responderA, para, asunto, texto, html, adjuntos = [], fecha = new Date() }) {
  const encabezados = [
    `From: ${remitente(nombre, de, viaNexo)}`,
    `To: <${para}>`,
    ...(responderA && esMailValido(responderA) ? [`Reply-To: <${responderA}>`] : []),
    `Subject: ${encabezado(asunto)}`,
    `Date: ${fecha.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${de.split('@')[1]}>`,
    'MIME-Version: 1.0'
  ];
  const parte = (limite, tipo, contenido) =>
    [`--${limite}`, `Content-Type: ${tipo}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', base64EnLineas(contenido)].join(
      '\r\n'
    );

  // El cuerpo: texto solo, o texto y HTML como alternativas del mismo mail.
  let cuerpo;
  if (!html) {
    cuerpo = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64EnLineas(texto)];
  } else {
    const limite = `nexo-${randomBytes(12).toString('hex')}`;
    cuerpo = [
      `Content-Type: multipart/alternative; boundary="${limite}"`,
      '',
      parte(limite, 'text/plain', texto),
      parte(limite, 'text/html', html),
      `--${limite}--`
    ];
  }
  if (!adjuntos.length) return [...encabezados, ...cuerpo].join('\r\n');

  // Con adjuntos, el cuerpo va primero y cada archivo después (multipart/mixed).
  const limite = `nexo-${randomBytes(12).toString('hex')}`;
  return [
    ...encabezados,
    `Content-Type: multipart/mixed; boundary="${limite}"`,
    '',
    `--${limite}`,
    ...cuerpo,
    ...adjuntos.flatMap(({ nombre: archivo, tipo, contenido }) => [
      `--${limite}`,
      `Content-Type: ${tipo}; name="${nombreAdjunto(archivo)}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${nombreAdjunto(archivo)}"`,
      '',
      base64EnLineas(contenido)
    ]),
    `--${limite}--`
  ].join('\r\n');
}

const escaparHtml = (texto) =>
  String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// El cuerpo de todos los mails de Nexo: el texto plano y el HTML salen de los
// mismos datos. Estilos en línea (los clientes de mail ignoran los <style>) y
// sin imágenes, que muchos bloquean hasta que se las deja ver. `boton` es
// { texto, url }; `codigo`, uno de los que se tipean en Nexo (hist. §108), que
// va grande y separado para leerlo de un vistazo. `marca` va arriba y al
// final: Nexo, o el negocio cuando sale desde su propio mail (hist. §187).
// `bloques` (el resumen del día, hist. §238) son tablas cortas después de los
// párrafos: { titulo, filas: [{ nombre, valor }], nota }.
export function plantillaMail({ titulo, parrafos, bloques = [], codigo, boton, pie, marca = 'Nexo' }) {
  const pieTexto = pie ?? 'Si no fuiste vos, podés ignorar este mail.';
  const texto = [
    titulo,
    '',
    ...parrafos.flatMap((p) => [p, '']),
    ...bloques.flatMap((b) => [
      b.titulo.toUpperCase(),
      ...b.filas.map((f) => `${f.nombre}: ${f.valor}`),
      ...(b.nota ? [b.nota] : []),
      ''
    ]),
    ...(codigo ? [codigo, ''] : []),
    ...(boton ? [`${boton.texto}: ${boton.url}`, ''] : []),
    pieTexto,
    '',
    marca
  ].join('\n');
  const html = `<!DOCTYPE html><html lang="es-AR"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#111">
<div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e5e5e5;border-radius:12px;overflow:hidden">
<div style="background:#000;color:#fff;padding:16px 24px;font-size:18px;font-weight:bold;letter-spacing:.5px">${escaparHtml(marca)}</div>
<div style="padding:24px">
<h1 style="margin:0 0 16px;font-size:20px">${escaparHtml(titulo)}</h1>
${parrafos.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${escaparHtml(p)}</p>`).join('\n')}
${bloques
  .map(
    (b) => `<h2 style="margin:24px 0 8px;font-size:13px;letter-spacing:.5px;text-transform:uppercase;color:#555">${escaparHtml(b.titulo)}</h2>
<table role="presentation" style="width:100%;border-collapse:collapse;font-size:15px">${b.filas
      .map(
        (f) =>
          `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${escaparHtml(f.nombre)}</td><td style="padding:6px 0 6px 12px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap;font-weight:bold">${escaparHtml(f.valor)}</td></tr>`
      )
      .join('')}</table>${b.nota ? `\n<p style="margin:8px 0 0;font-size:13px;color:#555">${escaparHtml(b.nota)}</p>` : ''}`
  )
  .join('\n')}
${
  codigo
    ? `<p style="margin:20px 0;padding:16px;background:#f5f5f5;border-radius:8px;text-align:center;font-size:32px;font-weight:bold;letter-spacing:8px;font-family:'Courier New',monospace">${escaparHtml(codigo)}</p>`
    : ''
}
${
  boton
    ? `<p style="margin:20px 0"><a href="${escaparHtml(boton.url)}" style="display:inline-block;background:#000;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px">${escaparHtml(boton.texto)}</a></p>
<p style="margin:0 0 12px;font-size:13px;color:#555;word-break:break-all">Si el botón no anda, copiá este enlace: ${escaparHtml(boton.url)}</p>`
    : ''
}
<p style="margin:20px 0 0;font-size:13px;color:#555">${escaparHtml(pieTexto)}</p>
</div></div></body></html>`;
  return { texto, html };
}

// Lee las respuestas del servidor. Una respuesta puede ocupar varias líneas
// ("250-…") y termina en la que lleva un espacio después del código ("250 …").
function lectorSmtp(socket) {
  let buffer = '';
  let lineas = [];
  const listas = [];
  let esperando = null;
  let fallo = null;

  const entregar = () => {
    if (!esperando) return;
    if (listas.length) {
      esperando.resolver(listas.shift());
      esperando = null;
    } else if (fallo) {
      esperando.rechazar(fallo);
      esperando = null;
    }
  };

  socket.setEncoding('utf8');
  socket.on('data', (trozo) => {
    buffer += trozo;
    let fin;
    while ((fin = buffer.indexOf('\r\n')) !== -1) {
      const linea = buffer.slice(0, fin);
      buffer = buffer.slice(fin + 2);
      lineas.push(linea.slice(4));
      if (linea[3] !== '-') {
        listas.push({ codigo: Number(linea.slice(0, 3)), texto: lineas.join(' ') });
        lineas = [];
      }
    }
    entregar();
  });
  const cortar = (err) => {
    fallo ??=
      err instanceof MailError
        ? err
        : new MailError(`No se pudo hablar con el servidor de mail: ${err?.message ?? 'se cortó la conexión'}.`);
    entregar();
  };
  socket.on('error', cortar);
  socket.on('close', () => cortar(new MailError('El servidor de mail cortó la conexión.')));

  return () =>
    new Promise((resolver, rechazar) => {
      esperando = { resolver, rechazar };
      entregar();
    });
}

// La charla SMTP sobre un socket ya abierto. Separada de la conexión para que
// los tests la prueben contra un servidor falso sin TLS.
export async function conversarSmtp(socket, { usuario, clave, de, para, mensaje }) {
  socket.setTimeout(ESPERA_MS, () => socket.destroy(new MailError('El servidor de mail no respondió a tiempo.')));
  const leer = lectorSmtp(socket);

  const esperar = async (esperados, paso) => {
    const { codigo, texto } = await leer();
    if (!esperados.includes(codigo)) {
      // El texto del servidor nunca trae la clave: AUTH la manda en base64 y
      // la respuesta solo dice si la aceptó.
      if (paso === 'AUTH' && codigo === 535) {
        throw new MailError('El servidor de mail rechazó el usuario o la clave (NEXO_SMTP_USUARIO / NEXO_SMTP_CLAVE).');
      }
      throw new MailError(`El servidor de mail respondió ${codigo} en ${paso}: ${texto}`);
    }
  };
  const comando = async (linea, esperados, paso) => {
    socket.write(`${linea}\r\n`);
    await esperar(esperados, paso);
  };

  try {
    await esperar([220], 'el saludo');
    await comando(`EHLO ${os.hostname().replace(/[^a-zA-Z0-9.-]/g, '') || 'nexo'}`, [250], 'EHLO');
    await comando(`AUTH PLAIN ${Buffer.from(`\0${usuario}\0${clave}`).toString('base64')}`, [235], 'AUTH');
    await comando(`MAIL FROM:<${de}>`, [250], 'MAIL FROM');
    await comando(`RCPT TO:<${para}>`, [250, 251], 'RCPT TO');
    await comando('DATA', [354], 'DATA');
    // Una línea que empieza con punto se duplica (RFC 5321, 4.5.2): si no, el
    // servidor la tomaría como el fin del mensaje.
    await comando(`${mensaje.replace(/^\./gm, '..')}\r\n.`, [250], 'el envío');
    socket.end('QUIT\r\n');
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

function guardarStub({ para, asunto, texto, html, nombre, responderA, adjuntos }) {
  const carpeta = process.env.NEXO_MAIL_DIR || path.join(os.tmpdir(), 'nexo-mails');
  mkdirSync(carpeta, { recursive: true });
  const archivo = path.join(carpeta, `${Date.now()}-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(
    archivo,
    JSON.stringify(
      {
        para,
        asunto,
        texto,
        html: html ?? null,
        nombre: nombre ?? null,
        responderA: responderA ?? null,
        // De cada adjunto, lo que sirve para revisarlo (no el archivo entero).
        adjuntos: (adjuntos ?? []).map((a) => ({
          nombre: nombreAdjunto(a.nombre),
          tipo: a.tipo,
          bytes: a.contenido.length,
          comienzo: a.contenido.subarray(0, 8).toString('latin1')
        })),
        fecha: new Date().toISOString()
      },
      null,
      2
    )
  );
  return archivo;
}

export async function mandarMail({ para, asunto, texto, html, nombre, responderA, adjuntos }) {
  if (!esMailValido(para)) throw new MailError('El mail del destinatario no es válido.');
  if (typeof asunto !== 'string' || /[\r\n]/.test(asunto)) throw new MailError('El asunto no es válido.');
  // .invalid no existe (RFC 2606): es el de las cuentas de los negocios de
  // ejemplo de "Probar sin registrarse", que no son de nadie.
  if (/\.invalid$/i.test(para)) return;

  if (process.env.NEXO_MAIL === 'stub') {
    guardarStub({ para, asunto, texto, html, nombre, responderA, adjuntos });
    return;
  }
  const config = configuracion();
  if (!config) {
    throw new MailError('El mail de Nexo no está configurado: faltan NEXO_SMTP_USUARIO y NEXO_SMTP_CLAVE en .env.');
  }

  const mensaje = armarMensaje({ de: config.usuario, nombre, responderA, para, asunto, texto, html, adjuntos });
  const socket = tls.connect({ host: config.servidor, port: config.puerto, servername: config.servidor });
  await conversarSmtp(socket, { usuario: config.usuario, clave: config.clave, de: config.usuario, para, mensaje });
}
