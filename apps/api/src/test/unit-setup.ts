// Unit tests run with Driver Go switched on, so its existing tests keep testing it.
// Tests of the switched-off behaviour flip `env.FEATURE_DRIVER_GO` themselves.
process.env.FEATURE_DRIVER_GO = 'true';
// Refunds wait for an admin by default; most tests cover the automatic way. e2e-manual-refunds flips it.
process.env.REFUNDS_AUTOMATIC = 'true';
