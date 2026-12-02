-- PPF material shipments, grouped by country of shipment (India, Nigeria, ...)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run

CREATE TABLE IF NOT EXISTS public.shipment_countries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.material_shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- RESTRICT: a country that still has shipments cannot be deleted
  country_id UUID NOT NULL REFERENCES public.shipment_countries(id) ON DELETE RESTRICT,
  reference_no TEXT,                      -- waybill / tracking / invoice number
  shipped_by TEXT NOT NULL,               -- supplier or person who shipped it
  carrier TEXT,                           -- DHL, cargo agent, etc.
  shipping_method TEXT,                   -- air | sea | road
  shipped_at TIMESTAMP WITH TIME ZONE NOT NULL,
  arrived_at TIMESTAMP WITH TIME ZONE,    -- NULL = still in transit
  received_by TEXT,
  items JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ material, quantity, unit, unit_price, amount }]
  materials_cost NUMERIC NOT NULL DEFAULT 0 CHECK (materials_cost >= 0),
  shipping_cost NUMERIC NOT NULL DEFAULT 0 CHECK (shipping_cost >= 0),
  customs_cost NUMERIC NOT NULL DEFAULT 0 CHECK (customs_cost >= 0),
  other_cost NUMERIC NOT NULL DEFAULT 0 CHECK (other_cost >= 0),
  total_cost NUMERIC NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS material_shipments_country_idx ON public.material_shipments (country_id, shipped_at DESC);

ALTER TABLE public.shipment_countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_shipments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can access shipment_countries" ON public.shipment_countries;
CREATE POLICY "Authenticated users can access shipment_countries" ON public.shipment_countries
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Authenticated users can access material_shipments" ON public.material_shipments;
CREATE POLICY "Authenticated users can access material_shipments" ON public.material_shipments
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS update_material_shipments_updated_at ON public.material_shipments;
CREATE TRIGGER update_material_shipments_updated_at
    BEFORE UPDATE ON public.material_shipments
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- Default countries
INSERT INTO public.shipment_countries (name) VALUES ('India'), ('Nigeria')
ON CONFLICT (name) DO NOTHING;
