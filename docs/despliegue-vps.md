# Despliegue en una VPS

Guía para instalar la plataforma en un servidor propio. **Todo corre en
la VPS**: la app, la base de datos y los archivos. El único servicio
externo de pago es el proveedor de IA (y las tarifas de Meta por mensajes
de plantilla de WhatsApp).

Todo lo específico del negocio (instrucciones del asistente, servicios,
menús, tasas) se guarda como configuración en su base de datos, no en el
código.

```
Internet ──HTTPS──► Caddy ──► app (Next.js)          127.0.0.1:3000
                          └─► Supabase (API gateway)  127.0.0.1:8000
                                 ├─ Postgres, Auth, REST, Realtime, Storage
                                 └─ pooler de Postgres 127.0.0.1:5432 (solo local)
```

Carpetas que usa la guía:

| Carpeta                 | Contenido            |
| ----------------------- | -------------------- |
| `/opt/supabase-project` | Supabase autoalojado |
| `/opt/wacrm`            | Este repositorio     |
| `/opt/backups`          | Copias de seguridad  |

## 1. Requisitos

- VPS Ubuntu o Debian, **8 GB de RAM y 4 núcleos recomendados**
  (Supabase pide 4 GB y 2 núcleos como mínimo, sin contar la app) y
  80 GB de disco SSD.
- Docker con el plugin `docker compose` **v2.24.4 o superior**.
- Dos subdominios apuntando a la IP de la VPS, por ejemplo:
  - `crm.tu-dominio.es`: el panel y el webhook de WhatsApp;
  - `api.tu-dominio.es`: la API de Supabase.
- Una cuenta de correo con SMTP (la del negocio sirve) para invitar
  operadores y recuperar contraseñas.
- Una app de Meta con WhatsApp Cloud API y una clave del proveedor de IA.

## 2. Cortafuegos

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
```

Docker se salta `ufw` con los puertos que publica. Por eso la app y
Supabase se atan a `127.0.0.1` (pasos 3 y 6) y solo Caddy queda expuesto.

## 3. Supabase autoalojado

Versión fijada: `self-hosted/v0.8.6`.

```bash
cd /opt
git clone --depth 1 --branch self-hosted/v0.8.6 https://github.com/supabase/supabase
mkdir supabase-project
cp -rf supabase/docker/. supabase-project
cd supabase-project
cp .env.example .env
printf 'ref=self-hosted/v0.8.6\n' > .supabase-version
sh utils/generate-keys.sh
sh utils/add-new-auth-keys.sh
```

**Nunca arranques con las claves de ejemplo.** Revisa `.env` y ajusta:

| Variable                                                                                   | Valor                                                                |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                                                                        | Contraseña larga (antes del primer arranque)                         |
| `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`                                                 | Acceso al panel Studio (letras y números, sin caracteres especiales) |
| `SUPABASE_PUBLIC_URL`                                                                      | `https://api.tu-dominio.es`                                          |
| `API_EXTERNAL_URL`                                                                         | `https://api.tu-dominio.es/auth/v1`                                  |
| `SITE_URL`                                                                                 | `https://crm.tu-dominio.es`                                          |
| `ADDITIONAL_REDIRECT_URLS`                                                                 | `https://crm.tu-dominio.es/**`                                       |
| `SMTP_ADMIN_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SENDER_NAME` | Datos del correo del negocio                                         |

Copia el archivo que ata los puertos a localhost y arranca:

```bash
cp /opt/wacrm/deploy/supabase/docker-compose.override.yml /opt/supabase-project/
cd /opt/supabase-project
docker compose pull
sh run.sh start
docker compose ps                         # todos «healthy»
ss -tlnp | grep -E ':(8000|5432|6543)\b'  # todos en 127.0.0.1
```

Si algún puerto aparece en `0.0.0.0` o `[::]`, para y revisa el override
antes de seguir.

Anota de `.env` las claves `ANON_KEY` y `SERVICE_ROLE_KEY`: son las que
usa la app.

El panel Studio no se publica. Para abrirlo desde tu equipo:

```bash
ssh -L 8000:127.0.0.1:8000 usuario@vps     # y abre http://localhost:8000
```

## 4. Migraciones de la base de datos

Desde el repositorio, en la VPS:

```bash
cd /opt/wacrm
DRY_RUN=1 bash deploy/apply-migrations.sh   # lista las pendientes
bash deploy/apply-migrations.sh             # las aplica
```

El script localiza el contenedor de Postgres de Supabase (también en
Dokploy), aplica en orden las migraciones de `supabase/migrations/` que
falten, cada una en su propia transacción, y las anota en
`supabase_migrations.schema_migrations`. Se para en el primer error. Usa
la contraseña del propio contenedor, así que no hay que escribirla. Si
hay más de un Postgres de Supabase en el servidor, indica cuál con
`DB_CONTAINER=<nombre>`. Repítelo en cada actualización si el
`CHANGELOG.md` dice «Migration required».

## 5. Variables de la app

```bash
cd /opt/wacrm
cp .env.local.example .env.local
```

| Variable                        | Valor                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | `https://api.tu-dominio.es`                                                                                                         |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `ANON_KEY` de Supabase                                                                                                              |
| `SUPABASE_SERVICE_ROLE_KEY`     | `SERVICE_ROLE_KEY` de Supabase                                                                                                      |
| `ENCRYPTION_KEY`                | `openssl rand -hex 32`. Cifra las claves guardadas en la base de datos: no la cambies después o tendrás que volver a introducirlas. |
| `META_APP_SECRET`               | Meta for Developers → App Settings → Basic                                                                                          |
| `NEXT_PUBLIC_SITE_URL`          | `https://crm.tu-dominio.es`                                                                                                         |
| `NEXT_PUBLIC_APP_LOCALE`        | `es`                                                                                                                                |
| `AUTOMATION_CRON_SECRET`        | `openssl rand -hex 32` (lo usa el servicio `cron`)                                                                                  |

Opcionales del asistente: `AI_REPLY_DEBOUNCE_MS` (espera para agrupar
mensajes seguidos, 8000 por defecto) y `AI_EFFORT` (`low` recomendado con
Claude Opus 5.5 o Sonnet 5.5).

Las claves del proveedor de IA **no** van aquí: se introducen en el panel
(Configuración → Asistente de IA) y se guardan cifradas. `.env.local`
nunca se sube al repositorio.

## 6. Arrancar la app

```bash
cd /opt/wacrm
docker compose up -d --build
```

Se levantan dos servicios:

- `app`: la aplicación, en `127.0.0.1:3000`;
- `cron`: llama cada minuto a los procesos programados de la app.

Cualquier cambio en una variable `NEXT_PUBLIC_*` necesita `--build`.

## 7. HTTPS con Caddy

```bash
sudo apt install caddy
sudo cp /opt/wacrm/deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile      # pon tus dos dominios
sudo systemctl reload caddy
```

Caddy obtiene y renueva los certificados solo. Del dominio de la API
solo publica las rutas que usa la app (`/rest/v1`, `/auth/v1`,
`/storage/v1`, `/realtime/v1`); el resto, incluido Studio, responde 404.

## 8. Primera cuenta y WhatsApp

1. Abre `https://crm.tu-dominio.es` y regístrate: la primera cuenta es la
   propietaria. El correo de confirmación sale por el SMTP del paso 3.
2. Configuración → WhatsApp: introduce el Phone Number ID, el token de
   acceso y un token de verificación.
3. En Meta for Developers → WhatsApp → Configuración, pon como webhook
   `https://crm.tu-dominio.es/api/whatsapp/webhook` con el mismo token de
   verificación y suscríbete al campo `messages`.
4. Escribe al número desde un móvil y comprueba que el mensaje aparece en
   la bandeja.

## 9. Asistente de IA

En Configuración → Asistente de IA el administrador elige:

- proveedor (Anthropic, OpenAI o compatible con OpenAI), modelo y clave;
- las instrucciones del asistente (contexto del negocio);
- respuesta automática activada y el tope de respuestas por conversación
  (hasta 500).

Prueba el asistente en Agentes → Playground antes de activar la respuesta
automática.

## 10. Copias de seguridad

`deploy/backup.sh` guarda la base de datos (`pg_dump`) y los archivos de
Storage, conserva 14 días y, si configuras `RCLONE_REMOTE`, copia cada
backup fuera de la VPS. **Hazlo**: una copia que solo vive en la misma
VPS se pierde con ella.

```bash
sudo crontab -e
# Cada día a las 03:30:
30 3 * * * SUPABASE_DIR=/opt/supabase-project BACKUP_DIR=/opt/backups sh /opt/wacrm/deploy/backup.sh >> /var/log/wacrm-backup.log 2>&1
```

Lánzalo una vez a mano y revisa que crea `db-*.dump` y `storage-*.tar.gz`.

**Restaurar:** pruébalo al menos una vez en otra máquina con el mismo
Supabase instalado, antes de necesitarlo de verdad:

```bash
docker exec -i -e PGPASSWORD=<POSTGRES_PASSWORD> supabase-db \
  pg_restore -h localhost -U supabase_admin -d postgres --clean --if-exists < db-AAAAMMDD-HHMMSS.dump
tar -xzf storage-AAAAMMDD-HHMMSS.tar.gz -C /opt/supabase-project/volumes
```

## 11. Actualizar

App:

```bash
cd /opt/wacrm
git pull
bash deploy/apply-migrations.sh   # aplica solo las migraciones nuevas
docker compose up -d --build
```

Supabase: haz antes una copia de seguridad y sigue la guía oficial
«Update your self-hosted deployment». No cambies imágenes sueltas: la
compatibilidad entre versiones solo está garantizada por versión
completa.
