// Unit tests run with Driver Go switched on, so its existing tests keep testing it.
// Tests of the switched-off behaviour flip `env.FEATURE_DRIVER_GO` themselves.
process.env.FEATURE_DRIVER_GO = 'true';
