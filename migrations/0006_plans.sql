-- SPDX-License-Identifier: AGPL-3.0-only

ALTER TABLE organizations ADD COLUMN plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'team', 'pro'));
