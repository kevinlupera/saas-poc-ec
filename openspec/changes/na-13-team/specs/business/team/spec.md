# Spec Delta

## Purpose

Lets a business give people access with a role that limits what they see and do, and keeps its team consistent with the professionals who take appointments.

## ADDED Requirements

### Requirement: Invite a person
The system SHALL let an owner or admin invite a person by email with one role: owner, admin, reception or professional. An invitation SHALL expire after 7 days. The email SHALL name the business and the role and say where to accept, and the inviter SHALL be told whether it was sent, failed, or could not be confirmed.

#### Scenario: Admin invites a receptionist
- **WHEN** an admin invites "ana@example.com" as reception
- **THEN** a pending invitation exists for 7 days and an email goes to that address

#### Scenario: Email could not be sent
- **WHEN** the mail service refuses the message
- **THEN** the invitation stays pending and the inviter is told the email failed

#### Scenario: Invalid input
- **WHEN** an invitation has a malformed email or an unknown role
- **THEN** it is refused as invalid naming the field, and nothing is sent

#### Scenario: Already a member
- **WHEN** the email belongs to a member of the business
- **THEN** it is refused as a conflict and nothing is sent

### Requirement: Invitations end with the inviter's rights
When a member is removed or their role changes, the system SHALL cancel the pending invitations they made and could no longer make.

#### Scenario: Removed admin
- **WHEN** an admin who invited someone is removed before the person accepts
- **THEN** that invitation can no longer be accepted

#### Scenario: Owner becomes admin
- **WHEN** an owner with pending invitations as owner and as reception becomes admin
- **THEN** only the invitation as reception stays pending

### Requirement: Who manages the team
Only an owner or admin of the business SHALL see its team or change it. Everyone else, including members of another business, SHALL get the same forbidden answer. An API key SHALL neither see nor change it, whatever its scopes.

#### Scenario: Reception tries to invite
- **WHEN** a receptionist or a professional invites someone, or lists the team
- **THEN** it is refused as forbidden

#### Scenario: Another business
- **WHEN** an owner acts on the team of a business they do not belong to
- **THEN** it is refused with the same forbidden answer

#### Scenario: Member or invitation of another business
- **WHEN** an owner changes or removes, within their own business, a member or invitation that belongs to another one
- **THEN** it is refused as not found and nothing changes in either business

#### Scenario: Rights lost meanwhile
- **WHEN** an admin is removed while a change they requested is still being processed
- **THEN** a change applied after their removal is refused as forbidden

#### Scenario: API key
- **WHEN** an API key holding every scope it can hold lists the team or invites an admin
- **THEN** it is refused as forbidden

### Requirement: Only owners manage owners
Only an owner SHALL invite someone as owner, give or take away the role of owner, or remove an owner.

#### Scenario: Admin names an owner
- **WHEN** an admin invites an owner, or changes a member's role to owner
- **THEN** it is refused as forbidden

#### Scenario: Admin sees an owner's invitation
- **WHEN** an admin lists the team while an invitation as owner is pending
- **THEN** it is shown without its id, which only an owner receives

#### Scenario: Admin removes an owner
- **WHEN** an admin changes the role of an owner or removes them
- **THEN** it is refused as forbidden

### Requirement: A business always has an owner
The system SHALL refuse any role change or removal that would leave the business without an owner, also when several happen at the same time.

#### Scenario: The last owner
- **WHEN** the only owner changes their own role or removes themselves
- **THEN** it is refused as a conflict and they stay owner

#### Scenario: Two owners at once
- **WHEN** the only two owners take the role away from each other at the same moment
- **THEN** one change succeeds, the other is refused, and one owner remains

### Requirement: One live invitation per person
A business SHALL have at most one pending invitation per email, compared without case. Inviting again SHALL replace the earlier one with the new role and a new expiry, and send the email again.

#### Scenario: Invite again with another role
- **WHEN** a person with a pending invitation as reception is invited as admin
- **THEN** only the invitation as admin can be accepted

#### Scenario: Admin replaces an owner's invitation
- **WHEN** an admin invites as reception a person with a pending invitation as owner
- **THEN** it is refused as forbidden and the invitation as owner stays pending

### Requirement: Invitation emails are limited
The system SHALL refuse more than 20 invitations in 24 hours by one business, and more than 20 by one person across all their businesses, counting replaced and cancelled ones, so that nobody can use it to send mass email.

#### Scenario: Over the limit
- **WHEN** a business that made 20 invitations in the last 24 hours makes another
- **THEN** it is refused as too many requests and nothing is sent

#### Scenario: Several businesses
- **WHEN** a person who made 20 invitations in the last 24 hours from one business makes another from a second one
- **THEN** it is refused as too many requests and nothing is sent

### Requirement: Cancel an invitation
The system SHALL let whoever may make an invitation cancel it while it is pending. A cancelled or expired invitation SHALL NOT be accepted.

#### Scenario: Cancelled before accepting
- **WHEN** an admin cancels a pending invitation and the person then accepts it
- **THEN** acceptance is refused as not found and the person does not join

#### Scenario: Admin cancels an owner's invitation
- **WHEN** an admin cancels an invitation as owner
- **THEN** it is refused as forbidden

### Requirement: Only the invited person accepts
Accepting SHALL need both the link in the invitation email and an account whose verified email is the invited one. Without either, the invitation SHALL read as not found. A person signed in with the invited email SHALL be told that an invitation is waiting in their email, without what is needed to accept it.

#### Scenario: Another account
- **WHEN** a signed-in user opens the link of an invitation made to another email and accepts
- **THEN** it is refused as not found and nobody joins

#### Scenario: New person
- **WHEN** a person without an account signs up with the invited email, verifies it and opens their business page
- **THEN** they are told an invitation is waiting, and accept it by opening the email's link again

#### Scenario: Account without the email's link
- **WHEN** someone signed in with the invited email looks up their invitations without having the email
- **THEN** they learn the business and the role, and nothing they get lets them accept

### Requirement: Accept an invitation
Accepting SHALL make the person a member with the invited role and make that business the active one of the calling session. Joining and everything it needs SHALL happen together or not at all, and an invitation SHALL be used once.

#### Scenario: Person accepts
- **WHEN** the invited person accepts as reception
- **THEN** they are a member with that role and their session is in that business

#### Scenario: Accepted twice at once
- **WHEN** the same invitation is accepted by two simultaneous requests
- **THEN** the person is a member once

#### Scenario: Person who already owns a business
- **WHEN** the owner of a business accepts an invitation to another
- **THEN** they belong to both, each with its own role

### Requirement: Professionals join the agenda
A member whose role becomes professional SHALL have an active professional record linked to their account, named after them (or after their email when they have no name), in the business's first location. If the business has no location, one SHALL be created.

#### Scenario: First professional
- **WHEN** a person accepts as professional in a business with no location
- **THEN** the business has one location and one professional linked to that person

#### Scenario: Reception becomes professional
- **WHEN** an admin changes a receptionist's role to professional
- **THEN** a professional linked to that member exists

#### Scenario: Professional books their own agenda
- **WHEN** a member with the role professional books for another professional
- **THEN** it is refused as forbidden, while booking their own free slot is accepted

### Requirement: Plan limit of professionals
The system SHALL refuse to make someone a professional when the business's active professionals have reached its plan's limit. Inviting SHALL still be allowed, and the inviter SHALL be told when no place is left.

#### Scenario: No place when accepting
- **WHEN** a person accepts as professional in a business at its limit
- **THEN** it is refused as over the plan limit, they do not join, and the invitation stays pending

#### Scenario: No place when inviting
- **WHEN** an owner at the limit invites a professional
- **THEN** the invitation is made and the answer says no place is left

#### Scenario: Two people for the last place
- **WHEN** two invited professionals accept at the same time with one place left
- **THEN** exactly one joins

#### Scenario: Plan without locations
- **WHEN** a first location is needed and the plan allows none
- **THEN** it is refused as over the plan limit and nothing changes

#### Scenario: Other roles
- **WHEN** a person accepts as admin or reception in a business at its limit of professionals
- **THEN** they join

### Requirement: Change a member's role
The system SHALL let an owner or admin change a member's role, with effect on the member's next request. A professional who becomes reception SHALL leave the agenda as if removed from it; one who becomes admin or owner SHALL keep taking appointments. When the member leaves the agenda, the answer SHALL say how many upcoming appointments they still have.

#### Scenario: Role takes effect
- **WHEN** an admin becomes reception while signed in
- **THEN** their next request to change the business's settings is refused

#### Scenario: Professional becomes admin
- **WHEN** a professional's role changes to admin
- **THEN** their professional record stays active

### Requirement: Remove a member
The system SHALL let an owner or admin remove a member, who SHALL lose access on their next request, on every device and through connected agents. The answer SHALL say how many upcoming appointments they still have as a professional: those that start later and still take their time (not cancelled, a no-show or an expired hold).

#### Scenario: Removed while signed in
- **WHEN** a member is removed and then makes a request to the business
- **THEN** it is refused as forbidden

#### Scenario: Professional with appointments
- **WHEN** a professional with 3 upcoming appointments is removed
- **THEN** the answer says 3 and those appointments stay as booked

#### Scenario: Member of two businesses
- **WHEN** a person is removed from the business their session is in and still belongs to another
- **THEN** their session moves to the business they joined first among the rest

### Requirement: A professional who left keeps their history
A professional who left the agenda SHALL NOT be bookable nor count toward the plan's limit. Their record and appointments SHALL be kept, and joining again as professional SHALL bring back the same record.

#### Scenario: Booking someone who left
- **WHEN** anyone books a professional who was removed
- **THEN** it is refused as not found

#### Scenario: Booking while they are removed
- **WHEN** a professional is booked and removed at the same time
- **THEN** either the booking is refused, or it was made first and is counted among their upcoming appointments

#### Scenario: Place is freed
- **WHEN** a business at its limit removes a professional and another one accepts
- **THEN** the new one joins

#### Scenario: Return
- **WHEN** a removed professional is invited again as professional and accepts
- **THEN** their earlier record is active again, with its appointments

### Requirement: Suspended business
While a business is suspended, the system SHALL refuse to invite, cancel, accept, change a role or remove, and SHALL still show its team.

#### Scenario: Suspended
- **WHEN** an owner of a suspended business invites or removes someone, or an invited person accepts
- **THEN** it is refused as locked (423) and nothing changes

### Requirement: Team changes have a single way in
The system SHALL offer no other way to read the team, invite, accept, change roles, remove or leave that skips these rules.

#### Scenario: Identity service's own endpoints
- **WHEN** any member calls the identity service's endpoints for invitations or members directly, to read or to change
- **THEN** they answer not found and nothing changes

### Requirement: Team screen
The business page SHALL let an owner or admin see members and pending invitations, invite, change roles and remove after a confirmation, and SHALL tell a signed-in person about the invitations made to them.

#### Scenario: Invited person
- **WHEN** a person with a pending invitation opens the business page
- **THEN** they see the business, the role and that they accept from their email, whether or not they already have a business

#### Scenario: From the email
- **WHEN** they open the link of the invitation email while signed in
- **THEN** they can accept it there

#### Scenario: Reception opens the page
- **WHEN** a receptionist or a professional opens the business page
- **THEN** neither the team nor the business's configuration is shown
