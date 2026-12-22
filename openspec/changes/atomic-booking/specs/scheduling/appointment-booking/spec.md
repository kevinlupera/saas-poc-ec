# Spec Delta

## Purpose

Creates appointments (rule 2 of the user stories) so that a professional is never booked twice for the same time, whatever the number of simultaneous requests, and tells the caller who lost what else is free nearby.

## ADDED Requirements

### Requirement: Book an appointment
An authorized caller SHALL be able to book an appointment in a tenant by naming a professional, a service and a start instant. The system SHALL create it, confirmed, at the professional's location, ending at the start plus the service duration, and return its id, status, start and end. The appointment SHALL record who created it and occupy the service's buffers before and after as they are at booking time.

#### Scenario: Free slot
- **GIVEN** a professional working Monday 09:00-12:00 at a location open the same hours, and a 30-minute service
- **WHEN** a receptionist books that professional and service for Monday 10:00
- **THEN** a confirmed appointment from 10:00 to 10:30 is created and returned

#### Scenario: Buffers occupy the agenda
- **GIVEN** a booked 30-minute appointment at 10:00 for a service with a 15-minute buffer after
- **WHEN** another booking for 10:30 with the same professional is attempted
- **THEN** it is rejected as taken, and a later change to the service's buffers does not change the first appointment's occupied time

### Requirement: Only offered slots can be booked
A booking SHALL succeed only if its start is a slot the availability engine offers for that professional and service at that moment, with the location's and the professional's weekly hours, the professional's occupying appointments and the default booking rules. Otherwise the system SHALL reject it, as taken when only existing appointments prevent the slot and as unavailable for any other reason, return up to three nearby alternative slots, and create nothing.

#### Scenario: Outside working hours
- **WHEN** a booking is attempted for 13:00 with a professional who works 09:00-12:00
- **THEN** it is rejected as unavailable, with alternatives, and no appointment is created

#### Scenario: Off the slot grid
- **WHEN** a booking is attempted for 10:05 on a 15-minute grid
- **THEN** it is rejected as unavailable, with 10:00 and 10:15 among the alternatives

### Requirement: No double booking
Two occupying appointments of the same professional SHALL never have overlapping occupied time (appointment plus its buffers), even when the requests run at the same time. This SHALL be guaranteed by the database, not only by the re-check. Cancelled and no-show appointments SHALL NOT block a booking.

#### Scenario: Two clients pick the same slot
- **GIVEN** a free slot at 10:00
- **WHEN** two bookings for it with the same professional run concurrently
- **THEN** exactly one appointment is created, and the other request is told the time was just taken, with alternatives

#### Scenario: Many concurrent requests
- **WHEN** twenty bookings for the same professional and overlapping times run concurrently
- **THEN** the appointments created never overlap

#### Scenario: Other professionals are independent
- **WHEN** two bookings for the same time with different professionals run concurrently
- **THEN** both are created

#### Scenario: Cancelled appointment frees its time
- **GIVEN** a cancelled appointment at 10:00
- **WHEN** a booking for 10:00 with the same professional is made
- **THEN** it is created

### Requirement: Expired holds give way
A held appointment whose expiry has passed SHALL NOT block a booking. When a booking overlaps such a hold, the system SHALL cancel the hold in the same atomic operation and record the change in the status history with the reason that the hold expired. A held appointment SHALL always have an expiry.

#### Scenario: Expired hold
- **GIVEN** a hold at 10:00 that expired a minute ago
- **WHEN** a booking for 10:00 with the same professional is made
- **THEN** the booking is created and the hold becomes cancelled, with a history entry saying it expired

#### Scenario: Live hold
- **GIVEN** a hold at 10:00 that expires in ten minutes
- **WHEN** a booking for 10:00 with the same professional is attempted
- **THEN** it is rejected and the hold is unchanged

### Requirement: Answer when the time is taken
When another appointment holds the time, including when a concurrent booking just won it, the caller SHALL get a conflict answer meaning "that time was just taken", distinct from "unavailable", with up to three alternative slots of the same professional and service. Alternatives SHALL be the offered slots nearest in time to the requested start, from the requested local date to seven days after it, sorted by start.

#### Scenario: Alternatives after losing a race
- **GIVEN** a professional with free slots at 09:30, 10:30 and 11:00 besides the contested 10:00
- **WHEN** a booking for 10:00 loses the race
- **THEN** the answer says the time was just taken and lists 09:30, 10:30 and 11:00

#### Scenario: Nothing nearby
- **WHEN** the professional has no other offered slot in the next seven days
- **THEN** the answer still says the time was taken, with an empty list of alternatives

### Requirement: Who may book
Booking SHALL require, in the target tenant, permission over the whole agenda, or permission over one's own agenda when the professional is linked to the caller's user. A caller of another tenant, without either permission, or with only their own agenda for another professional SHALL get the same forbidden answer, and nothing SHALL be created. A professional or service that does not exist in the tenant SHALL get a not-found answer.

#### Scenario: Receptionist
- **WHEN** a member with permission over the whole agenda books any professional of the tenant
- **THEN** the booking proceeds

#### Scenario: Professional books themselves
- **WHEN** a professional with only their own agenda books the professional linked to their user
- **THEN** the booking proceeds; booking another professional is forbidden

#### Scenario: Another tenant
- **WHEN** a member of tenant A books in tenant B
- **THEN** the answer is forbidden, the same as a missing permission

#### Scenario: Unknown service
- **WHEN** the service id does not exist in the tenant
- **THEN** the answer is not found and nothing is created

### Requirement: Same booking over HTTP and MCP
The booking SHALL be available as a documented HTTP endpoint and as an MCP tool for agents, with the same rules, permissions and answers. Malformed input (missing or non-identifier ids, a start that is not an instant with a time zone) SHALL be rejected as invalid without creating anything.

#### Scenario: Agent books
- **WHEN** an agent authorized by a receptionist books a free slot through the MCP tool
- **THEN** the appointment is created exactly as through HTTP

#### Scenario: Invalid start
- **WHEN** the start is `2026-12-14 10:00` without a time zone
- **THEN** the request is rejected as invalid
