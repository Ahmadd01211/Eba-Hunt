# Search form polish

Goal: ordinary users see product filters first; saved searches and technical tuning remain optional collapsed sections. Seller feedback uses a threshold plus >=, <=, >, < comparisons, with >= as backward-compatible default. Blank threshold disables the condition, missing score remains unresolved. Preserve search settings and existing presets. Fix checkbox sizing independently from full-width text inputs. Keep core price/category/delivery/brand/score controls visible. Rebuild using tools/docker.ps1 and verify unit/browser flows, layout and comparison boundaries.


Completed: core filters first; saved searches and advanced controls collapsed; compact 18x18 checkbox; aligned condition/value controls for seller score and delivery. Seller operators are gte/lte/gt/lt, preserved in saved settings. Validation: 280 offline Python tests, 39 web unit tests, 16 browser tests, Ruff, production Docker build and health wait passed. Visual review at desktop width and mobile overflow check passed. Main port 3000 and API schema expose the updated controls. Rebuilt through tools/docker.ps1, which retained only current eligible image tags. Temporary port-3011 preview stopped.
