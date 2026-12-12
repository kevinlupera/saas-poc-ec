# Spec Delta

## Purpose

Decides which start times are offered for a service with a professional at a location (rule 1 of the user stories), so every booking surface (public page, panel, agents) offers the same slots and never one that cannot be honoured.

## ADDED Requirements

### Requirement: Slots for a service and a time range
Given a location, a service, one or more professionals and a UTC time range, the system SHALL return the bookable slots: for each professional, the start and end instants (UTC) of the service, sorted by start instant ascending and then by professional identifier ascending. A slot's end SHALL be its start plus the service duration; buffers SHALL NOT be part of the slot. The same input SHALL always produce the same slots.

#### Scenario: Open day with one professional
- **GIVEN** a location in `America/Guayaquil` open Monday 09:00-12:00, a professional working the same hours, a 30-minute service without buffers and a 30-minute slot interval
- **WHEN** slots are requested for that Monday
- **THEN** the result is 09:00, 09:30, 10:00, 10:30, 11:00 and 11:30 local (14:00-16:30 UTC), each 30 minutes long

#### Scenario: Several professionals
- **WHEN** slots are requested for two professionals
- **THEN** each slot names its professional, and a time when both are free appears once per professional

#### Scenario: Range edges
- **WHEN** the requested range starts or ends in the middle of a working block
- **THEN** only slots that start at or after the range start and start before the range end are returned

### Requirement: Working time of the location and the professional
A slot SHALL be offered only if the time it occupies (the service plus its buffers) lies entirely inside one opening block of the location and one working block of the professional on that local date. Weekly hours SHALL allow several blocks per day and SHALL be read in the location's local wall time.

#### Scenario: Split shift
- **GIVEN** a professional working 09:00-13:00 and 15:00-19:00 and a location open 08:00-20:00
- **WHEN** slots are requested for that day
- **THEN** no slot occupies any time between 13:00 and 15:00

#### Scenario: Professional hours wider than the location
- **GIVEN** a professional working 07:00-21:00 at a location open 09:00-18:00
- **WHEN** slots are requested
- **THEN** every slot lies within 09:00-18:00

#### Scenario: Closed weekday
- **WHEN** the location has no opening block on a weekday
- **THEN** no slot is offered on that weekday

### Requirement: Date exceptions
An exception for a local date (holiday, vacation, permit, special schedule) SHALL replace the weekly hours of that date for the location or the professional it belongs to. An exception with no blocks SHALL mean closed or absent for the whole date.

#### Scenario: Holiday closes the location
- **GIVEN** a location exception for a date with no blocks
- **WHEN** slots are requested for that date
- **THEN** no slot is offered that date for any professional

#### Scenario: Professional on vacation
- **GIVEN** a professional exception with no blocks for a date
- **WHEN** slots are requested for that date
- **THEN** that professional has no slots that date and other professionals keep theirs

#### Scenario: Special schedule for one day
- **GIVEN** a location usually open 09:00-18:00 with an exception for one date of 09:00-13:00
- **WHEN** slots are requested for that date
- **THEN** every slot that date lies within 09:00-13:00, and other dates still use 09:00-18:00

### Requirement: No conflicts with existing occupation
A slot SHALL NOT overlap, including the new appointment's buffers, any time the professional already has occupied: blocks, external calendar events, and existing appointments with their own buffers. Appointments that are cancelled or no-show SHALL NOT occupy time, nor SHALL a hold whose expiry is at or before the current instant. Intervals that only touch (one ends exactly when the other starts) SHALL NOT count as overlapping.

#### Scenario: Existing appointment with buffers
- **GIVEN** an existing confirmed appointment 10:00-10:30 whose service has a 10-minute buffer after
- **WHEN** slots are requested for a 30-minute service without buffers on a 15-minute interval
- **THEN** 09:30 is offered, 09:45, 10:00, 10:15 and 10:30 are not, and 10:45 is offered

#### Scenario: Back-to-back appointments
- **GIVEN** an existing appointment ending at 10:00 without buffers
- **WHEN** slots are requested for a service without buffers
- **THEN** a slot starting at 10:00 is offered

#### Scenario: Cancelled appointment frees its time
- **WHEN** an existing appointment is cancelled or marked no-show
- **THEN** its time is offered again

#### Scenario: Expired hold frees its time
- **GIVEN** a held appointment whose hold expired before the current instant
- **WHEN** slots are requested
- **THEN** its time is offered; a held appointment whose hold has not expired keeps its time occupied

#### Scenario: Block or external event
- **WHEN** the professional has a block (lunch, meeting) or an external calendar event over a time
- **THEN** no slot overlaps it, and the result does not reveal the event's details

### Requirement: Buffers of the requested service
The buffer before and after of the requested service SHALL be occupied agenda time: they SHALL fit inside working time and SHALL NOT overlap existing occupation, but SHALL NOT shift or lengthen the slot shown to the client.

#### Scenario: Buffer before at opening time
- **GIVEN** a location and professional open from 09:00 and a service with a 10-minute buffer before, on a 10-minute interval
- **WHEN** slots are requested
- **THEN** the first slot starts at 09:10, not 09:00

#### Scenario: Buffer after at closing time
- **GIVEN** working time until 18:00 and a 30-minute service with a 15-minute buffer after
- **WHEN** slots are requested
- **THEN** the last slot starts no later than 17:15

### Requirement: Required resources
When the service requires resources, the system SHALL evaluate each resource unit individually with its own occupied intervals. A slot SHALL be offered only if, for each required resource kind, at least one resource unit of that kind has no occupied interval overlapping the slot's full occupied time (service plus buffers).

#### Scenario: One room free
- **GIVEN** a service that needs a room and two rooms, one busy 10:00-11:00
- **WHEN** slots are requested for 10:00
- **THEN** the slot is offered (the other room is free)

#### Scenario: No resource free
- **GIVEN** a service that needs a room and every room busy 10:00-11:00
- **WHEN** slots are requested
- **THEN** no slot overlapping 10:00-11:00 is offered

#### Scenario: No resource of the required kind exists
- **GIVEN** a service that needs a room and a location with no rooms
- **WHEN** slots are requested
- **THEN** no slot is offered and the request is not rejected (zero resources is a valid business state)

### Requirement: Booking window
A slot SHALL start no earlier than the current instant plus the minimum notice, and no later than the end of the local date that is the maximum days ahead from the current local date (in the location's zone).

#### Scenario: Minimum notice
- **GIVEN** a 2-hour minimum notice and a current time of 09:10 local
- **WHEN** slots are requested for today
- **THEN** no slot starts before 11:10

#### Scenario: Maximum days ahead uses local end of day
- **GIVEN** a current local time of Monday 21:00 and a maximum of 7 days ahead
- **WHEN** slots are requested for the following week
- **THEN** slots on the following Monday up to closing time are offered, and slots on the following Tuesday are not

#### Scenario: Past times
- **WHEN** the requested range includes instants before the current time
- **THEN** no slot starts before the current instant, even with no minimum notice

### Requirement: Slot grid
Candidate slot starts SHALL step by the slot interval, anchored at the start of each effective working window (the intersection of a location opening block and a professional working block). A candidate whose buffer before or after, or whose service time, falls outside that window SHALL be discarded without shifting the grid.

#### Scenario: Slot interval
- **GIVEN** working time 09:00-11:00, a 45-minute service and a 30-minute interval
- **WHEN** slots are requested
- **THEN** the starts are 09:00, 09:30 and 10:00 (10:30 would end after 11:00)

#### Scenario: Grid anchor with buffer before
- **GIVEN** an effective working window of 09:00-11:00, a 30-minute service with a 10-minute buffer before, and a 30-minute slot interval
- **WHEN** slots are requested
- **THEN** candidate starts are evaluated at 09:00, 09:30, 10:00 and 10:30; 09:00 is discarded because its buffer starts at 08:50, and the offered slots are 09:30, 10:00 and 10:30

### Requirement: Daily and client caps
Caps SHALL count only occupying appointments (any status except cancelled, no-show and expired holds). A professional who already has the maximum number starting on a local date SHALL get no more slots that date. When a client context is given, a client with the maximum number of upcoming ones SHALL get no slots; without a client context the per-client cap SHALL NOT apply.

#### Scenario: Daily cap per professional
- **GIVEN** a cap of 8 appointments per day and a professional with 8 occupying appointments starting on a date
- **WHEN** slots are requested for that date
- **THEN** that professional has no slots that date

#### Scenario: Cancelled appointments do not count toward the daily cap
- **GIVEN** a cap of 8 per day and a professional with 7 occupying and 3 cancelled appointments on a date
- **WHEN** slots are requested for that date
- **THEN** that professional still has slots that date

#### Scenario: Cap per client
- **GIVEN** a cap of 2 upcoming appointments per client and a client who has 2
- **WHEN** slots are requested for that client
- **THEN** no slot is offered

#### Scenario: No client context
- **GIVEN** a cap of 2 upcoming appointments per client
- **WHEN** slots are requested without a client context (e.g. an anonymous visitor browsing the public page)
- **THEN** the per-client cap does not apply and slots are offered normally

### Requirement: Local schedules across daylight saving changes
Local working hours SHALL be converted to UTC per local date with the location's IANA zone, so that a block covers exactly the wall-clock time it names: a block edge inside a spring-forward gap SHALL be clamped to the transition (a block wholly inside it is empty), and a block start inside a repeated hour SHALL take its earlier pass. No slot SHALL be offered twice nor outside local working hours on a day the offset changes.

#### Scenario: Spring-forward day
- **GIVEN** a location in a zone that skips 02:00-03:00 on a date and working hours 01:00-05:00
- **WHEN** slots are requested on a 30-minute interval for a 30-minute service
- **THEN** the slots are 01:00, 01:30, 03:00, 03:30, 04:00 and 04:30 local, with no duplicate instants

#### Scenario: Block ending inside the gap
- **GIVEN** the same zone and date, and working hours 01:00-02:30
- **WHEN** slots are requested on a 30-minute interval for a 30-minute service
- **THEN** the slots are 01:00 and 01:30 local only

#### Scenario: Fall-back day
- **GIVEN** a location in a zone that repeats 01:00-02:00 on a date and working hours 01:00-03:00
- **WHEN** slots are requested on a 30-minute interval for a 30-minute service
- **THEN** both passes of 01:00 and 01:30 are offered, each at its own instant, then 02:00 and 02:30

#### Scenario: Repeated midnight
- **GIVEN** a zone that falls back from 01:00 to 00:00 at the start of a date
- **WHEN** a block ends at 24:00 the day before, or starts at 00:00 that date
- **THEN** both resolve to the first midnight: no slot is offered after closing the day before, and the date's first slot starts at that first midnight

#### Scenario: Zone without daylight saving
- **WHEN** the location is in `America/Guayaquil`
- **THEN** every local time maps to UTC with a fixed -05:00 offset

### Requirement: Invalid input is rejected
The system SHALL reject, with a validation error naming the field and never with partial results, a request with: an unknown IANA zone; a duration or slot interval that is not a positive whole number of minutes; negative buffers, notice or caps; a range that ends at or before it starts; weekly hours without exactly 7 days; a malformed local date or time; a block that does not start before it ends; two exceptions for the same date; or a professional listed twice.

#### Scenario: Unknown time zone
- **WHEN** slots are requested with time zone `Mars/Olympus`
- **THEN** the request is rejected with an error naming the time zone

#### Scenario: Zero duration
- **WHEN** slots are requested for a service of 0 minutes
- **THEN** the request is rejected

#### Scenario: Weekly hours missing a day
- **WHEN** a location's or professional's weekly hours list 6 days instead of 7
- **THEN** the request is rejected with a validation error, not a runtime crash

#### Scenario: Malformed time or date
- **WHEN** a block is `09:00-25:00` or an exception is dated `2026-02-30`
- **THEN** the request is rejected; a block ending at `24:00` (end of day) is accepted

#### Scenario: Duplicate exception date
- **WHEN** a location or a professional has two exceptions for the same date
- **THEN** the request is rejected instead of silently using one of them

### Requirement: Bounded and known input
The system SHALL reject, with a validation error naming the field, a maximum of days ahead over 365 and an existing appointment whose status is not a known appointment status.

#### Scenario: Huge maximum of days ahead
- **WHEN** slots are requested with a maximum of 1,000,000,000 days ahead
- **THEN** the request is rejected with a validation error, not a runtime crash

#### Scenario: Misspelled status
- **WHEN** an existing appointment has status `canceled`
- **THEN** the request is rejected instead of the appointment occupying its time forever

### Requirement: Response time
Calculating one month of slots for one professional SHALL take under 300 ms at the 95th percentile on the CI runner, for a realistic month (two blocks a day, holidays, blocks and around 200 existing appointments).

#### Scenario: Month for one professional
- **WHEN** a month of slots is calculated repeatedly for one professional with a realistic agenda
- **THEN** the 95th percentile of the calculation time is under 300 ms
