-- ============================================================================
-- Restaurant OS V1 — Migration 0012 (Lot 13 — Durcissement final des privilèges)
-- ============================================================================
-- Révoque tout privilège du rôle applicatif `ros_app` sur la table technique
-- `_ros_migrations` (utilisée exclusivement par le rôle `ros_migrator` lors des
-- déploiements de migrations SQL ; 0 accès applicatif requis).
-- Idempotent et sans impact sur `ros_migrator` ni sur les données métier.

REVOKE ALL ON TABLE _ros_migrations FROM ros_app;
