# Spec Delta

## Purpose

Lets a business keep the catalog of services it sells, with the duration, price and buffers that slot calculation and booking rely on, and control which of them clients can see or book.

## ADDED Requirements

### Requirement: Create a service
The system SHALL let a member allowed to change the business's settings create a service with a name, an optional description, an optional category, a duration, a price and buffers before and after. Omitted buffers SHALL be zero and a new service SHALL be visible and active.

#### Scenario: Owner creates a service
- **WHEN** an owner submits a service named "Corte" of 30 minutes, fixed price 8.00 and a 10-minute buffer after
- **THEN** the service exists in that business with those values, visible and not archived

#### Scenario: Member without the permission
- **WHEN** a receptionist or a professional submits a new service
- **THEN** it is refused as forbidden and nothing is created

#### Scenario: Another tenant
- **WHEN** a user submits a service to a business they do not belong to
- **THEN** it is refused with the same forbidden answer as a missing permission

#### Scenario: Suspended business
- **WHEN** a member of a suspended business submits a service
- **THEN** it is refused as locked (423) and nothing is created

### Requirement: Service input is validated
The system SHALL refuse a service whose name is blank or over 100 characters, whose description is over 1000 characters, whose category is over 50 characters, whose duration is not a whole number from 5 to 1440 minutes, or whose buffers are not whole numbers from 0 to 240 minutes, with an error naming the field, and SHALL store nothing.

#### Scenario: Duration too short
- **WHEN** a service is submitted with a duration of 2 minutes
- **THEN** it is refused as invalid naming the duration

#### Scenario: Negative buffer
- **WHEN** a service is submitted with a buffer before of -5
- **THEN** it is refused as invalid naming that buffer

#### Scenario: Names are trimmed
- **WHEN** a service is submitted with the name "  Corte  " and a category of only spaces
- **THEN** it is stored as "Corte" with no category

### Requirement: Price kinds
A service's price SHALL be fixed (an amount), from (a starting amount), free (no amount) or not set (no amount). Amounts SHALL be whole minor units of the business's currency from 0 up to 2147483647; the system SHALL refuse a fixed or from price without an amount and a free or unset price with one.

#### Scenario: Starting price
- **WHEN** a service is submitted with price kind "from" and amount 1500
- **THEN** it is stored and returned as a price from 15.00

#### Scenario: Free with an amount
- **WHEN** a service is submitted with price kind "free" and amount 500
- **THEN** it is refused as invalid naming the price

#### Scenario: Template sample without a price
- **WHEN** a business is created from a template whose sample service has no price
- **THEN** that service is stored with price not set

### Requirement: List services
The system SHALL let any member of the business, and an API key or agent with an agenda scope or the business settings scope, list its services with every stored field, sorted by name. Archived services SHALL be left out unless the caller asks for them.

#### Scenario: Receptionist lists services
- **WHEN** a receptionist lists the services of their business
- **THEN** every active service is returned with its duration, price, buffers and whether it is hidden

#### Scenario: Including archived services
- **WHEN** a member lists services asking for archived ones too
- **THEN** archived services are returned as well, each marked archived

### Requirement: Edit a service
The system SHALL let a member allowed to change the business's settings change any field of a service, validated as on creation. A change SHALL NOT alter appointments already booked: their times and occupied time stay as booked.

#### Scenario: Longer duration
- **WHEN** an admin changes a service's duration from 30 to 45 minutes
- **THEN** new bookings use 45 minutes and existing appointments keep their times

#### Scenario: Unknown service
- **WHEN** an admin edits a service id that does not exist in their business
- **THEN** it is refused as not found, the same for another tenant's service

### Requirement: Hidden services
A hidden service SHALL stay bookable by staff, API keys and agents of the business, and SHALL never be offered to clients: client-facing service data SHALL leave it out, and every list the business or its agents read SHALL mark it as hidden.

#### Scenario: Staff book a hidden service
- **WHEN** a receptionist books a hidden service in a free slot
- **THEN** the appointment is created

#### Scenario: Business profile
- **WHEN** a member or an agent reads the business's profile
- **THEN** a hidden service is listed marked as hidden

#### Scenario: Client-facing catalog
- **WHEN** the business's services are presented to clients
- **THEN** hidden and archived services are not included

### Requirement: Archive instead of delete
The system SHALL NOT delete services. An admin SHALL be able to archive a service and restore it; an archived service SHALL NOT be bookable, and appointments that used it SHALL keep referring to it.

#### Scenario: Book an archived service
- **WHEN** anyone books an archived service
- **THEN** it is refused as service not found

#### Scenario: Archived while someone books it
- **WHEN** a service is archived between a booking's check and its creation
- **THEN** the booking answers as for an unknown service and no appointment is created

#### Scenario: Restore
- **WHEN** an admin restores an archived service
- **THEN** it is listed and bookable again

### Requirement: Buffers occupy time but are not shown to clients
Buffers SHALL occupy the professional's agenda before and after the appointment, and SHALL NOT be part of a slot, an appointment's start and end, or client-facing service data.

#### Scenario: Slot with buffers
- **WHEN** a 30-minute service with a 10-minute buffer after is booked at 10:00
- **THEN** the appointment runs 10:00 to 10:30 and the next slot for that professional starts no earlier than 10:40

#### Scenario: Client-facing data
- **WHEN** a service is presented to clients
- **THEN** its name, description, category, duration and price are shown and its buffers are not

### Requirement: Type change keeps services the business touched
When a business changes its type (NA-01), the system SHALL remove only the services copied from the earlier template that were never edited, and SHALL keep every service the business created or edited, archived or not, whatever field changed.

#### Scenario: Sample with an edited price
- **WHEN** an owner changes only the price of a sample service and then changes the business type
- **THEN** that service stays and the new type's samples are added

#### Scenario: Untouched sample
- **WHEN** an owner changes the business type without editing a sample service
- **THEN** that sample is removed and the new type's samples are added
