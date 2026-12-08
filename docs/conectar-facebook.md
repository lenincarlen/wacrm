# Conectar con Facebook

Guía para activar el botón **«Conectar con Facebook»** del CRM, el mismo
tipo de conexión que usan Kommo o SendPulse:

- **WhatsApp**: registro integrado de Meta (*Embedded Signup*).
- **Messenger e Instagram**: inicio de sesión de Facebook para empresas,
  con selección de páginas.

Se hace **una vez por instalación** (por VPS). Cada cliente que instale
el CRM en su propio servidor necesita su propia app de Meta y sus propias
variables; no hay nada específico de un cliente en el código.

Los nombres de los menús de Meta cambian con frecuencia. Si alguno no
coincide, busca el equivalente en el panel de desarrolladores.

## Requisitos

- Un **dominio con HTTPS** apuntando al CRM (por ejemplo
  `https://crm.tudominio.com`). Facebook no permite iniciar sesión ni
  enviar webhooks a direcciones `http://`.
- Una cuenta de **Meta Business** (portfolio comercial) de la empresa.
- Ser administrador del portfolio comercial y de la página de Facebook.

## 1. Crear la app de Meta

1. Entra en <https://developers.facebook.com/apps> → **Crear app**.
2. Tipo de app: **Empresa** (*Business*). Vincúlala al portfolio comercial
   de la empresa.
3. En **Configuración de la app → Básica**:
   - **Dominios de la app**: tu dominio (`crm.tudominio.com`).
   - **URL de la política de privacidad** y **de las condiciones**:
     obligatorias para publicar la app.
   - Copia el **identificador de la app** (`META_APP_ID`) y la **clave
     secreta** (`META_APP_SECRET`). La clave secreta no se comparte con
     nadie ni se guarda en el código.
4. Añade los productos **WhatsApp**, **Inicio de sesión con Facebook para
   empresas**, **Messenger** e **Instagram**.

## 2. Inicio de sesión con Facebook para empresas

En **Inicio de sesión con Facebook para empresas → Configuración**:

- Activa **Inicio de sesión con el SDK de JavaScript**.
- **Dominios permitidos para el SDK de JavaScript**:
  `https://crm.tudominio.com`.
- **URI de redireccionamiento de OAuth válidos**:
  `https://crm.tudominio.com/`.

En **Configuraciones → Crear configuración**, crea dos:

### Configuración para WhatsApp

- Variante: **Registro insertado de WhatsApp** (*WhatsApp Embedded
  Signup*).
- Tipo de token: **token de acceso de usuario del sistema**, con
  caducidad **nunca**.
- Activos: **cuentas de WhatsApp**.
- Permisos: `whatsapp_business_management` y
  `whatsapp_business_messaging`.
- Copia el **ID de configuración** → `META_WA_SIGNUP_CONFIG_ID`.

### Configuración para Messenger e Instagram

- Tipo de token: **token de acceso de usuario**.
- Activos: **páginas** y **cuentas de Instagram**.
- Permisos: `pages_show_list`, `pages_manage_metadata`,
  `pages_messaging`, `instagram_basic`, `instagram_manage_messages` y
  `business_management`.
- Copia el **ID de configuración** → `META_PAGES_LOGIN_CONFIG_ID`.

## 3. Webhooks

Elige una frase aleatoria larga como token de verificación; será
`META_WEBHOOK_VERIFY_TOKEN`. Configura primero las variables del paso 4
y despliega: Meta comprueba la URL en el momento de guardarla.

- **WhatsApp → Configuración → Webhook**
  - URL de devolución: `https://crm.tudominio.com/api/whatsapp/webhook`
  - Token de verificación: el valor de `META_WEBHOOK_VERIFY_TOKEN`
  - Suscribe el campo **messages**.
- **Webhooks → Page** (Messenger)
  - URL: `https://crm.tudominio.com/api/meta/webhook`
  - Mismo token de verificación.
  - Campos: **messages**, **messaging_postbacks**, **message_reads**,
    **message_deliveries**.
- **Webhooks → Instagram**
  - URL: `https://crm.tudominio.com/api/meta/webhook`
  - Mismo token de verificación.
  - Campos: **messages**, **messaging_postbacks**.

No hace falta suscribir cada página o número a mano: el CRM lo hace al
conectarlos.

## 4. Variables en el servidor

En Dokploy → aplicación del CRM → **Environment** (no son build args):

```
META_APP_ID=…
META_APP_SECRET=…
META_WEBHOOK_VERIFY_TOKEN=…
META_WA_SIGNUP_CONFIG_ID=…
META_PAGES_LOGIN_CONFIG_ID=…
```

Vuelve a desplegar. El CRM lee estos valores al arrancar, sin reconstruir
la imagen. Si falta alguno, el botón no aparece y solo queda el
formulario manual.

## 5. Probar

Para WhatsApp:

1. Entra al CRM como administrador → **Configuración → WhatsApp** →
   **Conectar con Facebook**.
2. En la ventana de Meta elige (o crea) el negocio, la cuenta de WhatsApp
   Business y el número, y verifícalo con el código por SMS o llamada.
3. Al cerrar la ventana el CRM registra el número, lo suscribe al webhook
   y muestra un **PIN de 6 dígitos una sola vez**. Guárdalo: es el PIN de
   verificación en dos pasos del número y el CRM no lo almacena.

Para Messenger e Instagram:

1. **Configuración → Messenger e Instagram** → **Conectar con Facebook**.
2. En la ventana de Meta autoriza las páginas (y sus cuentas de Instagram
   profesionales vinculadas).
3. El CRM muestra la lista: marca los canales que quieres atender y pulsa
   **Conectar**. Los tokens de página se guardan cifrados y no caducan.
   No pasan por el navegador.

Si el número ya tenía un PIN de verificación en dos pasos (por ejemplo,
porque venía de otro proveedor), el registro fallará con un aviso.
Introduce ese PIN en el formulario manual de abajo y guarda.

## Modo desarrollo, verificación y revisión de Meta

- Mientras la app está en **modo desarrollo**, solo pueden usar el botón
  las personas con un rol en la app (administrador, desarrollador o
  evaluador). Para una empresa que usa el CRM con sus propias cuentas,
  esto suele ser suficiente.
- Para que cualquier cliente pueda conectarse, la app tiene que pasar a
  **modo en vivo**. Eso exige:
  - **verificación del negocio** en Meta Business;
  - **revisión de la app** con acceso avanzado a los permisos anteriores;
  - para WhatsApp de terceros, darse de alta como **proveedor tecnológico**
    (*Tech Provider*) de Meta.
