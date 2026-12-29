# Spec Delta

## Purpose

Lets a person who signed up create their own business from a business type, so that it starts with a configuration that already makes sense and can be changed until the first booking.

## ADDED Requirements

### Requirement: Business types on offer
The system SHALL let a signed-in user list the available business types with a key and a display name. A type added by platform staff SHALL appear without a deployment.

#### Scenario: List the types
- **WHEN** a signed-in user asks for the business types
- **THEN** every published type is returned, including barbería and consultorio

#### Scenario: Anonymous caller
- **WHEN** a caller without a session or token asks for the business types
- **THEN** the request is refused as unauthenticated

### Requirement: Self-service business creation
The system SHALL let a user with a verified email create a business by giving its name and type, and SHALL make that user its owner. This SHALL work the same for accounts created with email and with Google.

#### Scenario: Email account
- **WHEN** a user who signed up with email and verified it submits a name and a type
- **THEN** the business exists, the user is its owner and it records the chosen type

#### Scenario: Google account
- **WHEN** a user who signed up with Google submits a name and a type
- **THEN** the result is the same as for an email account

#### Scenario: Created business is active
- **WHEN** the business has just been created
- **THEN** the user's session acts on that business without signing in again, even if it was acting on another one

#### Scenario: Business created by staff meanwhile
- **WHEN** a signed-in user without an active business submits a creation and already owns a business
- **THEN** the creation is refused and the session acts on the business they own

### Requirement: One self-registered business per owner
The system SHALL refuse self-service creation to a user who already owns a business, with an error that states the reason. The rule SHALL NOT limit the locations of a business, and platform staff SHALL still be able to create further businesses for that owner.

#### Scenario: User already owns a business
- **WHEN** a user who owns a business submits another creation
- **THEN** it is refused as a conflict and nothing is created

#### Scenario: Second business through staff
- **WHEN** staff create a business (SA-05) for a user who already owns one
- **THEN** the business is created with that user as its owner

### Requirement: Creation input is validated
The system SHALL refuse an invalid name, an unknown type or a public address already in use, with an error the caller can tell apart, and SHALL create nothing.

#### Scenario: Unknown type
- **WHEN** the submitted type does not exist
- **THEN** the request is refused and no business is created

#### Scenario: Address already in use
- **WHEN** the business's public address belongs to another business
- **THEN** the request is refused with a conflict and no business is created

### Requirement: Creation is atomic
The system SHALL create the business, its ownership and its preloaded configuration together or not at all.

#### Scenario: Failure while preloading
- **WHEN** any part of the creation fails
- **THEN** no business, ownership or configuration remains and the user can try again

#### Scenario: Repeated submission
- **WHEN** the same user submits the same creation twice at once
- **THEN** exactly one business is created

### Requirement: Template preloads the configuration
A new business SHALL start with the terminology, sample services, custom fields and policies of the current version of the chosen type, stored as the business's own.

#### Scenario: Four parts preloaded
- **WHEN** a business is created as a barbería
- **THEN** its terminology, custom fields and policies equal the template's, and its services include each sample service with the template's name and duration

#### Scenario: Later template version
- **WHEN** staff publish a new version of the type after the business was created
- **THEN** the business's configuration does not change

#### Scenario: Assisted creation
- **WHEN** staff create a business from the same type (SA-05)
- **THEN** it starts with the same four parts

### Requirement: Reading the starting configuration
The system SHALL let members of a business read its type, terminology, custom fields and policies, and whether the type can still be changed.

#### Scenario: Member reads
- **WHEN** a member of the business reads its configuration
- **THEN** the business's own values and whether the type can still be changed are returned

#### Scenario: Other business
- **WHEN** a user reads the configuration of a business they do not belong to
- **THEN** the answer is the same refusal as for a missing permission, revealing nothing

### Requirement: Change of type before the first booking
The system SHALL let the owner change the business type while the business has never had a booking. The change SHALL replace terminology, custom fields and policies with those of the new type's current version, and SHALL replace the previous type's sample services.

#### Scenario: Successful change
- **WHEN** the owner of a barbería without bookings changes it to consultorio
- **THEN** its type, terminology, custom fields, policies and sample services are those of consultorio, and no untouched barbería sample service remains

#### Scenario: Owner's own services survive
- **WHEN** the business has a service the owner created or edited
- **THEN** changing the type keeps that service

#### Scenario: Same type
- **WHEN** the owner submits the type the business already has, even after staff published a newer version of it
- **THEN** nothing changes

#### Scenario: Unknown type
- **WHEN** the new type does not exist
- **THEN** the change is refused and the configuration stays as it was

#### Scenario: Caller without permission
- **WHEN** a member who may not manage the business, or a user from another business, requests the change
- **THEN** it is refused with the same answer and nothing changes

### Requirement: Type is fixed after the first booking
The system SHALL refuse to change the type once the business has had any booking, whatever that booking's status, with an error that states the reason.

#### Scenario: Business with a booking
- **WHEN** the owner requests the change and the business has one booking
- **THEN** it is refused as a conflict and the configuration stays as it was

#### Scenario: Cancelled booking
- **WHEN** the business's only booking was cancelled
- **THEN** the change is still refused

#### Scenario: Booking at the same moment
- **WHEN** the first booking and a change of type happen concurrently
- **THEN** the change never completes after the booking exists, and the booking never refers to a removed service

### Requirement: Configuration is isolated and respects suspension
The system SHALL keep the business's configuration invisible and unwritable to every other business, and SHALL refuse changes while the business is suspended.

#### Scenario: Cross-tenant access
- **WHEN** a query runs in the context of another business
- **THEN** it neither reads nor modifies the configuration

#### Scenario: Suspended business
- **WHEN** the owner of a suspended business requests a change of type
- **THEN** it is refused as suspended and nothing changes

### Requirement: Onboarding screens
The web SHALL offer, in Spanish, a screen to name the business and choose its type, and a way to change the type that states what it replaces and is unavailable after the first booking. Screens SHALL work from 320 px, by keyboard and in both themes.

#### Scenario: First visit
- **WHEN** a signed-in user without a business opens the screen
- **THEN** they can enter a name, choose a type, create the business and see the preloaded configuration

#### Scenario: Request fails
- **WHEN** the API refuses or does not answer
- **THEN** a safe Spanish message is shown, the entered data stays and the user can retry

#### Scenario: Change no longer allowed
- **WHEN** the business already has a booking
- **THEN** the screen does not offer the change and explains why
