const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    // Stub the UI barrel for service tests (see src/__mocks__/ui-next.js).
    // Must precede the `@ohif/(.*)` catch-all below, which would send it to
    // `platform/ui-next/src` and pull the whole component graph into babel.
    '^@ohif/ui-next$': '<rootDir>/src/__mocks__/ui-next.js',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
};
