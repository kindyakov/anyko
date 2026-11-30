"""Production entry point. Only the processor's allowlisted events reach Docker."""

import json
import logging
import os


def main():
    with os.fdopen(os.dup(1), 'w', encoding='utf-8', buffering=1) as events:
        with open(os.devnull, 'wb') as discard:
            os.dup2(discard.fileno(), 1)
            os.dup2(discard.fileno(), 2)

        logger = logging.getLogger('anyko.mineru')
        logger.addHandler(logging.StreamHandler(events))
        logger.setLevel(logging.INFO)
        logger.propagate = False

        try:
            import uvicorn

            uvicorn.run('processor:app', host='0.0.0.0', port=8020, workers=1,
                        log_level='warning', access_log=False)
        except (Exception, SystemExit):
            logger.error(json.dumps({
                'schemaVersion': 1, 'service': 'mineru', 'environment': 'production',
                'event': 'mineru_startup_failed', 'errorCode': 'MINERU_SERVER_FAILED',
            }))
            raise


if __name__ == '__main__':
    main()
