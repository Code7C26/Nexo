# Todo para presentar Nexo

| Archivo | Para qué |
|---|---|
| `Presentación — Nexo.html` | Las diapositivas. Se abren con doble clic, sin internet. Flechas o el puntero para avanzar, **F** para pantalla completa, `#13` al final de la dirección salta a la del QR. **Inicio** vuelve a la pantalla del principio. |
| `media/` | Los videos de la presentación. **Tienen que viajar junto al HTML** (la misma carpeta `docs/pitch` entera en el pendrive): la presentación los busca ahí. La diapositiva 1 espera con "Presionar cualquier tecla para empezar" (F pone pantalla completa sin arrancarlo) y la tecla arranca el video de apertura; los de la 12 y la 34 (el de inglés, con sonido) arrancan con un clic o con →. Mientras suena: Espacio pausa, Esc o → lo cierran. |
| `Guía para presentar — Nexo.pdf` | Qué decir en cada diapositiva, lo técnico explicado simple y qué contestar si preguntan. |
| `Factura de compra de ejemplo.pdf` y `.jpg` | Para la demo de Compras → Nueva compra → "Cargar desde la factura", en Lola Indumentaria. Una sola lectura por vez: la IA tiene cupo. |
| `QR/Conocer Nexo.png` | Lleva a la página de Nexo (nexosystem.duckdns.org): qué es, los planes y cómo empezar. |
| `QR/Probar Nexo.png` | Lleva a nexosystem.duckdns.org/app#/probar: entrar a un negocio de ejemplo sin registrarse. |
| `QR/Repositorio en GitHub.png` | Lleva al código, el README y el manual. |
| `QR/Instagram @nexosystem.app.png` | Lleva al Instagram de Nexo. |
| `Tarjeta — Nexo.pdf` | La tarjeta para repartir al invitar a probar (9 × 5 cm, una cara por página): para mandar a una imprenta. Frente: "Probalo con tu negocio" con el QR de Probar Nexo. Dorso: el Instagram y el código. |
| `Tarjetas para imprimir — Nexo.pdf` | La misma en una A4 con 10 por cara y marcas de corte. Se imprime en doble faz, girando por el borde largo y al 100 % (sin "Ajustar a la página"), y se corta por las marcas. |

Nada de esta carpeta se edita a mano: se rearma desde las fuentes.

- La presentación sale de `docs/pitch/fuentes/index.html`: `npm run presentacion` (en la raíz).
- La guía, la factura, los QR y la tarjeta salen de `redes/pitch/guia.html`, `docs/pitch/fuentes/factura-textil-norte.html`, `docs/pitch/fuentes/qr/` y `docs/pitch/fuentes/tarjeta.html`: `npm run guia` (en `redes/`, después de `npm install`).

Si cambia una diapositiva, se corren los dos y se suben los archivos nuevos.
