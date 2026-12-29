# Spec Delta

## Purpose

Defines when a business opens and when each professional works, so that only real working time is offered.

## ADDED Requirements

### Requirement: Weekly hours with several blocks per day
The system SHALL let an owner or admin set the weekly opening hours of the business and of each active professional, in local time of the location, with up to 10 blocks per day. Saving SHALL replace the whole week. Blocks that touch SHALL be joined. A malformed block, or two that overlap, SHALL be refused naming the problem.

#### Scenario: Split shift
- **WHEN** an admin sets a professional's Monday to 9:00-13:00 and 15:00-19:00
- **THEN** both blocks are stored, and a booking at 14:00 that Monday is refused as not offered

#### Scenario: Overlapping blocks
- **WHEN** a day has 9:00-13:00 and 12:00-15:00
- **THEN** it is refused as invalid and nothing changes

#### Scenario: Opening hours before any professional
- **WHEN** a business without a location sets its opening hours
- **THEN** its first location is created with them

### Requirement: A professional never works outside the opening hours
The system SHALL refuse a professional's hours that leave the opening hours, naming the weekdays. It SHALL refuse opening hours that would leave an active professional outside, naming each one and the weekdays, and SHALL change nobody's hours on its own. This SHALL hold under concurrent changes.

#### Scenario: Hours past closing time
- **WHEN** the business closes at 20:00 and a professional is given 19:00-21:00
- **THEN** it is refused as a conflict and their hours stay as they were

#### Scenario: Business closes earlier
- **WHEN** the opening hours are cut to 18:00 while Ana works until 19:00
- **THEN** it is refused naming Ana and the day, and both weeks stay as they were

#### Scenario: Archived professional
- **WHEN** the opening hours no longer cover those of an archived professional
- **THEN** the change is accepted and that professional has no hours if they return

### Requirement: Who reads and who writes
Only an owner, an admin or an API key with the business settings scope SHALL set hours. Whoever sets hours, and reception, SHALL read everyone's hours; a professional SHALL read only their own. Anyone else SHALL get the same forbidden answer. A suspended business SHALL change nothing.

#### Scenario: Professional
- **WHEN** a professional reads the schedule, then tries to set their own hours
- **THEN** they see the opening hours and their own, and the change is refused as forbidden

#### Scenario: Another business
- **WHEN** an owner sets, within their own business, the hours of another business's professional
- **THEN** it is refused as not found

### Requirement: Booked appointments stay
Changing hours SHALL NOT move or cancel appointments already booked.

#### Scenario: Shorter day
- **WHEN** a professional's hours no longer cover a booked appointment
- **THEN** the appointment keeps its time and status
