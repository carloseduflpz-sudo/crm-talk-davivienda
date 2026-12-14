-- Días que se trabajan medio día (valen 0.5 día hábil en el ritmo, la proyección y el MTD). JSON de fechas del mes.
ALTER TABLE goals ADD COLUMN half_days TEXT NOT NULL DEFAULT '[]';
