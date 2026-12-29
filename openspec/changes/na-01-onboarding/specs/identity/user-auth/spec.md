# Spec Delta

## ADDED Requirements

### Requirement: Continue to onboarding without a business
Tras confirmar una sesión, con email o con Google, el frontend SHALL llevar o invitar a crear su negocio a la persona que no pertenece a ninguno, sin interrumpir una autorización de agente en curso.

#### Scenario: User without a business
- **WHEN** una persona sin negocio llega al retorno autenticado, con email o con Google
- **THEN** se le ofrece continuar a la creación de su negocio.

#### Scenario: User with a business
- **WHEN** una persona que ya pertenece a un negocio llega al retorno autenticado
- **THEN** no se le pide crear otro.

## MODIFIED Requirements

### Requirement: Email password registration
El frontend SHALL permitir solicitar una cuenta con nombre, email y contraseña, confirmando localmente que ambas contraseñas coinciden. SHALL distinguir la aceptación de la solicitud de la existencia de una sesión y permitir continuar a verificación cuando no se haya iniciado sesión.

#### Scenario: Invalid registration data
- **WHEN** el email no es válido, falta un campo obligatorio o las contraseñas no coinciden
- **THEN** no se envía la solicitud y se muestran los errores correspondientes.

#### Scenario: Registration accepted without session
- **WHEN** la API acepta el registro pero no confirma una sesión
- **THEN** se muestra la siguiente acción de verificación o acceso sin afirmar que la persona ya inició sesión ni revelar si el email existía.

#### Scenario: Registration with session
- **WHEN** la API acepta el registro y confirma una sesión
- **THEN** se navega al retorno autenticado, desde donde la persona sin negocio continúa a la creación del suyo; el formulario de registro no pide datos del negocio.
