const { app } = require('electron');

// Hiding the BrowserWindow starts too late to prevent app activation at launch.
if (app.isReady()) throw new Error('The macOS E2E activation policy must be set before ready');
app.setActivationPolicy('accessory');
