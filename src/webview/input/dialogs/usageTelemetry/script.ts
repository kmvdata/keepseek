import type { WebviewFragment } from '../../composition';

export const usageTelemetryDeclarationFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.declaration',
  source: `
      var usageTelemetryOverlay = document.getElementById('usageTelemetryDialogOverlay');
      var usageTelemetryRangeGroup = document.getElementById('usageTelemetryRangeGroup');
      var usageTelemetryNotice = document.getElementById('usageTelemetryNotice');
      var usageTelemetryAttemptsNotice = document.getElementById('usageTelemetryAttemptsNotice');
      var usageTelemetryLoading = document.getElementById('usageTelemetryLoading');
      var usageTelemetryEmpty = document.getElementById('usageTelemetryEmpty');
      var usageTelemetryContent = document.getElementById('usageTelemetryContent');
      var usageTelemetryCardTokensValue = document.getElementById('usageTelemetryCardTokensValue');
      var usageTelemetryCardTokensDetail = document.getElementById('usageTelemetryCardTokensDetail');
      var usageTelemetryCardCostValue = document.getElementById('usageTelemetryCardCostValue');
      var usageTelemetryCardCostDetail = document.getElementById('usageTelemetryCardCostDetail');
      var usageTelemetryCardActivityValue = document.getElementById('usageTelemetryCardActivityValue');
      var usageTelemetryCardActivityDetail = document.getElementById('usageTelemetryCardActivityDetail');
      var usageTelemetryCardCacheValue = document.getElementById('usageTelemetryCardCacheValue');
      var usageTelemetryCardCacheDetail = document.getElementById('usageTelemetryCardCacheDetail');
      var usageTelemetryDailyMetrics = document.getElementById('usageTelemetryDailyMetrics');
      var usageTelemetryDailySection = document.getElementById('usageTelemetryDailySection');
      var usageTelemetryHourlySection = document.getElementById('usageTelemetryHourlySection');
      var usageTelemetryDailyChart = document.getElementById('usageTelemetryDailyChart');
      var usageTelemetryDailyCaption = document.getElementById('usageTelemetryDailyCaption');
      var usageTelemetryHourlyChart = document.getElementById('usageTelemetryHourlyChart');
      var usageTelemetryHourlyCaption = document.getElementById('usageTelemetryHourlyCaption');
      var usageTelemetryHeatmap = document.getElementById('usageTelemetryHeatmap');
      var usageTelemetryHeatmapCaption = document.getElementById('usageTelemetryHeatmapCaption');
      var usageTelemetryModelDonut = document.getElementById('usageTelemetryModelDonut');
      var usageTelemetryModelList = document.getElementById('usageTelemetryModelList');
      var usageTelemetryProjectList = document.getElementById('usageTelemetryProjectList');
      var usageTelemetrySourceList = document.getElementById('usageTelemetrySourceList');
`.slice(1)
};

export const usageTelemetryButtonsFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.buttons',
  source: `
      var usageTelemetryCloseBtn = document.getElementById('usageTelemetryCloseBtn');
`.slice(1)
};

export const usageTelemetryStateFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.state',
  source: `
      var usageTelemetryState = {
        range: '7d',
        metric: 'tokens',
        requestId: '',
        sequence: 0,
        data: null,
        returnFocus: null
      };
      var usageTelemetryModelColors = ['#4c8dff', '#41b883', '#e0a44a', '#d9646b', '#9a7ad6', '#8a9099'];

      function usageTelemetryNextRequestId() {
        usageTelemetryState.sequence += 1;
        return 'usage-telemetry-' + Date.now() + '-' + usageTelemetryState.sequence;
      }

      function usageTelemetryNumber(value) {
        var number = Number(value);
        return Number.isFinite(number) && number >= 0 ? number : 0;
      }

      function usageTelemetryClear(element) {
        if (!element) return;
        while (element.firstChild) element.removeChild(element.firstChild);
      }

      function usageTelemetryNode(tag, className, text) {
        var element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined && text !== null) element.textContent = String(text);
        return element;
      }

      function usageTelemetryTokens(value) {
        var tokens = Math.max(0, Math.floor(usageTelemetryNumber(value)));
        if (tokens >= 1000000) {
          var millions = tokens / 1000000;
          return (millions >= 10 || Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)) + 'M';
        }
        if (tokens >= 1000) {
          var thousands = tokens / 1000;
          return (thousands >= 100 || Number.isInteger(thousands) ? thousands.toFixed(0) : thousands.toFixed(1)) + 'K';
        }
        return String(tokens);
      }

      function usageTelemetryCount(value) {
        return Math.max(0, Math.floor(usageTelemetryNumber(value))).toLocaleString();
      }

      function usageTelemetryPercent(value) {
        if (value === null || value === undefined) return t('usageTelemetryUnavailable');
        var number = Number(value);
        return Number.isFinite(number) ? number.toFixed(1) + '%' : t('usageTelemetryUnavailable');
      }

      function usageTelemetryCostText(entry) {
        if (!entry) return '';
        var amount = usageTelemetryNumber(entry.cost).toLocaleString(undefined, {
          minimumFractionDigits: 2, maximumFractionDigits: 4
        });
        return String(entry.currency || '') + amount;
      }

      function usageTelemetryCostListText(entries, requestCount) {
        if (Array.isArray(entries) && entries.length) return entries.map(usageTelemetryCostText).join(' · ');
        // A row with no request has no cost to price. Reporting "unknown" here
        // would suggest billable requests that were never priced.
        if (!(usageTelemetryNumber(requestCount) > 0)) return t('usageTelemetryNoRequests');
        return t('usageTelemetryCostUnknown');
      }

      function usageTelemetrySourceLabel(key, group) {
        if (group && group.purpose === 'session_title') return t('usageTelemetrySourceSessionTitle');
        var labels = {
          executor: 'usageTelemetrySourceExecutor',
          summary: 'usageTelemetrySourceSummary',
          retry: 'usageTelemetrySourceRetry',
          continuation: 'usageTelemetrySourceContinuation',
          background: 'usageTelemetrySourceBackground',
          reviewer: 'usageTelemetrySourceReviewer',
          subagent: 'usageTelemetrySourceSubagent',
          retrieval: 'usageTelemetrySourceRetrieval',
          router: 'usageTelemetrySourceRouter'
        };
        var key2 = labels[String(key || '')];
        return key2 ? t(key2) : (String(key || '') || t('usageTelemetrySourceUnknown'));
      }

      function usageTelemetryBars(container, points, valueOf, labelOf, formatValue, titleOf) {
        if (!container) return;
        usageTelemetryClear(container);
        if (!Array.isArray(points) || !points.length) {
          container.append(usageTelemetryNode('span', 'usage-telemetry-caption', t('usageTelemetryEmpty')));
          return;
        }
        var max = 0;
        points.forEach(function(point) { max = Math.max(max, valueOf(point)); });
        var strip = usageTelemetryNode('div', 'usage-telemetry-bars');
        points.forEach(function(point) {
          var value = valueOf(point);
          var label = labelOf(point);
          var column = usageTelemetryNode('div', 'usage-telemetry-bar-column');
          var caption = typeof titleOf === 'function' ? String(titleOf(point) || '') : '';
          if (!caption) caption = label;
          column.title = (caption ? caption + ' · ' : '') + formatValue(value);
          var track = usageTelemetryNode('div', 'usage-telemetry-bar-track');
          var fill = usageTelemetryNode('div', 'usage-telemetry-bar-fill');
          var ratio = max > 0 ? (value > 0 ? Math.max(0.08, value / max) : 0) : 0;
          fill.style.height = Math.round(ratio * 100) + '%';
          track.append(fill);
          column.append(track);
          column.append(usageTelemetryNode('span', 'usage-telemetry-bar-label', label));
          strip.append(column);
        });
        container.append(strip);
      }

      function usageTelemetryScrollToLatest(container) {
        if (!container) return;
        var apply = function() {
          if (container.scrollWidth > container.clientWidth) {
            container.scrollLeft = container.scrollWidth;
          }
        };
        apply();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
      }

      function usageTelemetryRenderTrendSections() {
        var isToday = usageTelemetryState.range === 'today';
        if (usageTelemetryDailySection) usageTelemetryDailySection.classList.toggle('hidden', isToday);
        if (usageTelemetryHourlySection) usageTelemetryHourlySection.classList.toggle('hidden', !isToday);
      }

      function usageTelemetryRenderDaily(data) {
        var points = data.daily && Array.isArray(data.daily.points) ? data.daily.points : [];
        var metric = usageTelemetryState.metric;
        var valueOf = function(point) {
          if (metric === 'sessions') return usageTelemetryNumber(point.sessions);
          return usageTelemetryNumber(point.tokens);
        };
        var formatValue = function(value) {
          if (metric === 'sessions') return t('usageTelemetrySessionCount', { count: value });
          return usageTelemetryTokens(value);
        };
        var labelStep = points.length > 60 ? Math.ceil(points.length / 12) : points.length > 14 ? 3 : 1;
        usageTelemetryBars(usageTelemetryDailyChart, points, valueOf, function(point) {
          if (!point) return '';
          var index = points.indexOf(point);
          if (points.length > 7 && index % labelStep !== 0) return '';
          var text = String(point.date || '');
          return text.length >= 10 ? text.slice(5) : text;
        }, formatValue);
        usageTelemetryScrollToLatest(usageTelemetryDailyChart);
        if (usageTelemetryDailyCaption) {
          var first = points.length ? String(points[0].date || '') : '';
          var last = points.length ? String(points[points.length - 1].date || '') : '';
          var parts = [];
          if (first && last) parts.push(first + ' ~ ' + last);
          if (data.empty === true) parts.push(t('usageTelemetryEmpty'));
          usageTelemetryDailyCaption.textContent = parts.join(' · ');
        }
      }

      function usageTelemetryPad2(value) {
        var text = String(value);
        return text.length < 2 ? '0' + text : text;
      }

      function usageTelemetryClockText(ms) {
        var date = new Date(ms);
        if (isNaN(date.getTime())) return '';
        return usageTelemetryPad2(date.getHours()) + ':' + usageTelemetryPad2(date.getMinutes());
      }

      function usageTelemetryDateTimeText(ms) {
        var date = new Date(ms);
        if (isNaN(date.getTime())) return '';
        return usageTelemetryPad2(date.getMonth() + 1) + '-' + usageTelemetryPad2(date.getDate())
          + ' ' + usageTelemetryClockText(ms);
      }

      function usageTelemetryRenderHourly(data) {
        var points = Array.isArray(data.hourly) ? data.hourly : [];
        var lastIndex = points.length - 1;
        usageTelemetryBars(usageTelemetryHourlyChart, points, function(point) {
          return usageTelemetryNumber(point.tokens);
        }, function(point) {
          var index = points.indexOf(point);
          if (index !== lastIndex && index % 3 !== 0) return '';
          return String(Math.round(usageTelemetryNumber(point.hour)));
        }, function(value) { return usageTelemetryTokens(value); }, function(point) {
          var bucketStart = Date.parse(point.startAt);
          if (isNaN(bucketStart)) return '';
          var index = points.indexOf(point);
          var bucketEnd = index === lastIndex
            ? Date.parse(data.rangeEnd)
            : Date.parse(points[index + 1].startAt);
          if (isNaN(bucketEnd)) bucketEnd = bucketStart + 3600000;
          return usageTelemetryClockText(bucketStart) + '–' + usageTelemetryClockText(bucketEnd);
        });
        usageTelemetryScrollToLatest(usageTelemetryHourlyChart);
        if (usageTelemetryHourlyCaption) {
          var windowStart = Date.parse(data.rangeStart);
          var windowEnd = Date.parse(data.rangeEnd);
          usageTelemetryHourlyCaption.textContent = isNaN(windowStart) || isNaN(windowEnd)
            ? ''
            : t('usageTelemetryHourlyWindowCaption', {
                start: usageTelemetryDateTimeText(windowStart),
                end: usageTelemetryDateTimeText(windowEnd)
              });
        }
      }

      function usageTelemetryHeatLevel(tokens, maxTokens) {
        if (!(tokens > 0)) return 0;
        if (!(maxTokens > 0)) return 1;
        var ratio = tokens / maxTokens;
        if (ratio >= 0.75) return 4;
        if (ratio >= 0.5) return 3;
        if (ratio >= 0.25) return 2;
        return 1;
      }

      function usageTelemetryRenderHeatmap(data) {
        if (!usageTelemetryHeatmap) return;
        usageTelemetryClear(usageTelemetryHeatmap);
        var heatmap = data.heatmap || {};
        var cells = Array.isArray(heatmap.cells) ? heatmap.cells : [];
        if (!cells.length) {
          usageTelemetryHeatmap.append(usageTelemetryNode('span', 'usage-telemetry-caption', t('usageTelemetryEmpty')));
          return;
        }
        var grid = usageTelemetryNode('div', 'usage-telemetry-heatmap-grid');
        var maxTokens = usageTelemetryNumber(heatmap.maxTokens);
        cells.forEach(function(cell) {
          var tokens = usageTelemetryNumber(cell.tokens);
          var element = usageTelemetryNode('div',
            'usage-telemetry-heat-cell usage-telemetry-heat-level-' + usageTelemetryHeatLevel(tokens, maxTokens));
          element.title = String(cell.date || '') + ' · ' + usageTelemetryTokens(tokens);
          grid.append(element);
        });
        usageTelemetryHeatmap.append(grid);
        if (usageTelemetryHeatmapCaption) {
          usageTelemetryHeatmapCaption.textContent = t('usageTelemetryHeatmapCaption', {
            start: String(heatmap.startDate || ''),
            end: String(heatmap.endDate || ''),
            peak: usageTelemetryTokens(maxTokens)
          });
        }
      }

      function usageTelemetryRenderModels(data) {
        var models = Array.isArray(data.models) ? data.models : [];
        if (usageTelemetryModelDonut) {
          usageTelemetryClear(usageTelemetryModelDonut);
          if (!models.length) {
            usageTelemetryModelDonut.append(usageTelemetryNode('span', 'usage-telemetry-caption', t('usageTelemetryNoModels')));
          } else {
            var total = 0;
            models.forEach(function(model) { total += usageTelemetryNumber(model.totalTokens); });
            var radius = 52;
            var circumference = 2 * Math.PI * radius;
            var svgNs = 'http://www.w3.org/2000/svg';
            var svg = document.createElementNS(svgNs, 'svg');
            svg.setAttribute('viewBox', '0 0 120 120');
            svg.setAttribute('width', '120');
            svg.setAttribute('height', '120');
            svg.setAttribute('class', 'usage-telemetry-donut-svg');
            var backdrop = document.createElementNS(svgNs, 'circle');
            backdrop.setAttribute('cx', '60');
            backdrop.setAttribute('cy', '60');
            backdrop.setAttribute('r', String(radius));
            backdrop.setAttribute('fill', 'none');
            backdrop.setAttribute('stroke-width', '14');
            backdrop.setAttribute('class', 'usage-telemetry-donut-backdrop');
            svg.append(backdrop);
            var offset = 0;
            models.forEach(function(model, index) {
              var value = usageTelemetryNumber(model.totalTokens);
              var share = total > 0 ? value / total : 0;
              if (!(share > 0)) return;
              var arc = document.createElementNS(svgNs, 'circle');
              arc.setAttribute('cx', '60');
              arc.setAttribute('cy', '60');
              arc.setAttribute('r', String(radius));
              arc.setAttribute('fill', 'none');
              arc.setAttribute('stroke-width', '14');
              arc.setAttribute('stroke', usageTelemetryModelColors[index % usageTelemetryModelColors.length]);
              arc.setAttribute('stroke-dasharray', (share * circumference).toFixed(2) + ' ' + circumference.toFixed(2));
              arc.setAttribute('stroke-dashoffset', (-offset).toFixed(2));
              arc.setAttribute('transform', 'rotate(-90 60 60)');
              svg.append(arc);
              offset += share * circumference;
            });
            var caption = document.createElementNS(svgNs, 'text');
            caption.setAttribute('x', '60');
            caption.setAttribute('y', '62');
            caption.setAttribute('text-anchor', 'middle');
            caption.setAttribute('class', 'usage-telemetry-donut-caption');
            caption.textContent = usageTelemetryTokens(total);
            svg.append(caption);
            usageTelemetryModelDonut.append(svg);
          }
        }

        if (!usageTelemetryModelList) return;
        usageTelemetryClear(usageTelemetryModelList);
        if (!models.length) {
          usageTelemetryModelList.append(usageTelemetryNode('div', 'usage-telemetry-row', t('usageTelemetryNoModels')));
          return;
        }
        var grandTotal = 0;
        models.forEach(function(model) { grandTotal += usageTelemetryNumber(model.totalTokens); });
        models.forEach(function(model, index) {
          var row = usageTelemetryNode('div', 'usage-telemetry-row');
          var swatch = usageTelemetryNode('span', 'usage-telemetry-swatch');
          swatch.style.background = usageTelemetryModelColors[index % usageTelemetryModelColors.length];
          var main = usageTelemetryNode('div', 'usage-telemetry-row-main');
          var title = model.other === true
            ? t('usageTelemetryOtherModels', { count: Math.max(0, Math.floor(usageTelemetryNumber(model.groupCount))) })
            : [String(model.sourceId || ''), String(model.modelId || '')].filter(Boolean).join(' / ');
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-title', title));
          var tokens = usageTelemetryNumber(model.totalTokens);
          var share = grandTotal > 0 ? tokens / grandTotal * 100 : 0;
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-detail',
            usageTelemetryTokens(tokens) + ' · ' + usageTelemetryPercent(share) + ' · '
            + t('usageTelemetryRequestCount', { count: usageTelemetryCount(model.requestCount) })));
          var tail = usageTelemetryNode('div', 'usage-telemetry-row-tail');
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-value',
            usageTelemetryCostListText(model.costByCurrency, model.requestCount)));
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-detail',
            t('usageTelemetryCacheRateShort', { rate: usageTelemetryPercent(model.cacheHitRate) })));
          row.append(swatch, main, tail);
          usageTelemetryModelList.append(row);
        });
      }

      function usageTelemetryRenderProjects(data) {
        if (!usageTelemetryProjectList) return;
        usageTelemetryClear(usageTelemetryProjectList);
        var projects = Array.isArray(data.projects) ? data.projects : [];
        if (!projects.length) {
          usageTelemetryProjectList.append(usageTelemetryNode('div', 'usage-telemetry-row', t('usageTelemetryNoProjects')));
          return;
        }
        projects.forEach(function(project) {
          var row = usageTelemetryNode('div', 'usage-telemetry-row');
          var main = usageTelemetryNode('div', 'usage-telemetry-row-main');
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-title',
            String(project.workspaceName || project.workspaceKey || '')));
          var details = [
            usageTelemetryTokens(project.totalTokens),
            t('usageTelemetryRequestCount', { count: usageTelemetryCount(project.requestCount) }),
            t('usageTelemetrySessionCount', { count: usageTelemetryCount(project.sessionCount) }),
            t('usageTelemetryActiveDaysCount', { count: usageTelemetryCount(project.activeDayCount) })
          ];
          if (project.incomplete === true) details.push(t('usageTelemetryIncompleteMarker'));
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-detail', details.join(' · ')));
          var tail = usageTelemetryNode('div', 'usage-telemetry-row-tail');
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-value',
            usageTelemetryCostListText(project.costByCurrency, project.requestCount)));
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-detail',
            t('usageTelemetryCacheRateShort', { rate: usageTelemetryPercent(project.cacheHitRate) })));
          row.append(main, tail);
          usageTelemetryProjectList.append(row);
        });
      }

      function usageTelemetryRenderSources(data) {
        if (!usageTelemetrySourceList) return;
        usageTelemetryClear(usageTelemetrySourceList);
        var sources = Array.isArray(data.sources) ? data.sources : [];
        if (!sources.length) {
          usageTelemetrySourceList.append(usageTelemetryNode('div', 'usage-telemetry-row', t('usageTelemetryNoSources')));
          return;
        }
        var grandTotal = 0;
        sources.forEach(function(source) { grandTotal += usageTelemetryNumber(source.totalTokens); });
        sources.forEach(function(source) {
          var row = usageTelemetryNode('div', 'usage-telemetry-row');
          var main = usageTelemetryNode('div', 'usage-telemetry-row-main');
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-title',
            usageTelemetrySourceLabel(source.key, source)));
          var tokens = usageTelemetryNumber(source.totalTokens);
          var share = grandTotal > 0 ? tokens / grandTotal * 100 : 0;
          main.append(usageTelemetryNode('span', 'usage-telemetry-row-detail',
            usageTelemetryTokens(tokens) + ' · ' + usageTelemetryPercent(share) + ' · '
            + t('usageTelemetryRequestCount', { count: usageTelemetryCount(source.requestCount) })));
          var tail = usageTelemetryNode('div', 'usage-telemetry-row-tail');
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-value',
            usageTelemetryCostListText(source.costByCurrency, source.requestCount)));
          tail.append(usageTelemetryNode('span', 'usage-telemetry-row-detail',
            t('usageTelemetryCacheRateShort', { rate: usageTelemetryPercent(source.cacheHitRate) })));
          row.append(main, tail);
          usageTelemetrySourceList.append(row);
        });
      }

      function usageTelemetryRenderNotice(data) {
        var totals = data.totals || {};
        var parts = [];
        if (data.incomplete === true) {
          parts.push(t('usageTelemetryIncompleteNotice', {
            sessions: usageTelemetryCount(data.incompleteSessionCount),
            failed: usageTelemetryCount(data.failedSessionCount),
            workspaces: usageTelemetryCount(data.failedWorkspaceCount),
            buckets: usageTelemetryCount(data.damagedBucketCount)
          }));
        }
        if (usageTelemetryNotice) {
          usageTelemetryNotice.textContent = parts.join(' ');
          usageTelemetryNotice.classList.toggle('hidden', !parts.length);
        }
        var attemptsParts = [];
        var attemptsWithoutUsage = usageTelemetryNumber(totals.attemptsWithoutUsage);
        if (attemptsWithoutUsage > 0) {
          attemptsParts.push(t('usageTelemetryAttemptsWithoutUsage', {
            attempts: usageTelemetryCount(attemptsWithoutUsage),
            observed: usageTelemetryCount(totals.observedAttemptCount),
            tokens: usageTelemetryTokens(usageTelemetryNumber(totals.observedTotalTokens))
          }));
        }
        if (usageTelemetryAttemptsNotice) {
          usageTelemetryAttemptsNotice.textContent = attemptsParts.join(' ');
          usageTelemetryAttemptsNotice.classList.toggle('hidden', !attemptsParts.length);
        }
      }

      function usageTelemetryRenderCards(data) {
        var totals = data.totals || {};
        if (usageTelemetryCardTokensValue) {
          usageTelemetryCardTokensValue.textContent = usageTelemetryTokens(totals.totalTokens);
        }
        if (usageTelemetryCardTokensDetail) {
          usageTelemetryCardTokensDetail.textContent = t('usageTelemetryTokensBreakdown', {
            prompt: usageTelemetryTokens(totals.promptTokens),
            cache: usageTelemetryTokens(totals.cacheHitTokens),
            completion: usageTelemetryTokens(totals.completionTokens)
          });
        }
        if (usageTelemetryCardCostValue) {
          usageTelemetryClear(usageTelemetryCardCostValue);
          var costs = Array.isArray(totals.costByCurrency) ? totals.costByCurrency : [];
          if (!costs.length) {
            usageTelemetryCardCostValue.append(
              usageTelemetryNode('span', 'usage-telemetry-cost-line', t('usageTelemetryCostUnknown')));
          } else {
            costs.forEach(function(entry) {
              usageTelemetryCardCostValue.append(
                usageTelemetryNode('span', 'usage-telemetry-cost-line', usageTelemetryCostText(entry)));
            });
          }
        }
        if (usageTelemetryCardCostDetail) {
          usageTelemetryCardCostDetail.textContent = t('usageTelemetryCostDetail', {
            priced: usageTelemetryCount(totals.pricedRequestCount),
            estimated: usageTelemetryCount(totals.estimatedRequestCount),
            unpriced: usageTelemetryCount(totals.unpricedRequestCount)
          });
        }
        if (usageTelemetryCardActivityValue) {
          usageTelemetryCardActivityValue.textContent = t('usageTelemetrySessionCount', {
            count: usageTelemetryCount(totals.activeSessionCount)
          });
        }
        if (usageTelemetryCardActivityDetail) {
          usageTelemetryCardActivityDetail.textContent = t('usageTelemetryActivityDetail', {
            days: usageTelemetryCount(totals.activeDayCount),
            requests: usageTelemetryCount(totals.requestCount),
            attempts: usageTelemetryCount(totals.providerAttemptCount)
          });
        }
        if (usageTelemetryCardCacheValue) {
          usageTelemetryCardCacheValue.textContent = usageTelemetryPercent(totals.cacheHitRate);
        }
        if (usageTelemetryCardCacheDetail) {
          usageTelemetryCardCacheDetail.textContent = t('usageTelemetryCacheDetail', {
            reported: usageTelemetryCount(totals.cacheReportedRequestCount),
            missing: usageTelemetryCount(totals.cacheMissingRequestCount)
          });
        }
      }

      function usageTelemetryRender() {
        var data = usageTelemetryState.data;
        usageTelemetryRenderTrendSections();
        if (!data) {
          if (usageTelemetryContent) usageTelemetryContent.classList.add('hidden');
          if (usageTelemetryEmpty) usageTelemetryEmpty.classList.remove('hidden');
          return;
        }
        usageTelemetryRenderNotice(data);
        var isEmpty = data.empty === true;
        if (usageTelemetryEmpty) usageTelemetryEmpty.classList.toggle('hidden', !isEmpty);
        if (usageTelemetryContent) usageTelemetryContent.classList.toggle('hidden', isEmpty);
        if (isEmpty) return;
        usageTelemetryRenderCards(data);
        usageTelemetryRenderDaily(data);
        usageTelemetryRenderHourly(data);
        usageTelemetryRenderHeatmap(data);
        usageTelemetryRenderModels(data);
        usageTelemetryRenderProjects(data);
        usageTelemetryRenderSources(data);
      }

      function usageTelemetryRenderRangeButtons() {
        if (!usageTelemetryRangeGroup) return;
        Array.from(usageTelemetryRangeGroup.querySelectorAll('button[data-usage-telemetry-range]')).forEach(function(button) {
          var active = button.getAttribute('data-usage-telemetry-range') === usageTelemetryState.range;
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }

      function usageTelemetryRenderMetricButtons() {
        if (!usageTelemetryDailyMetrics) return;
        Array.from(usageTelemetryDailyMetrics.querySelectorAll('button[data-usage-telemetry-metric]')).forEach(function(button) {
          var active = button.getAttribute('data-usage-telemetry-metric') === usageTelemetryState.metric;
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }

      function usageTelemetryRequest() {
        usageTelemetryState.requestId = usageTelemetryNextRequestId();
        // Switching ranges or reopening re-renders over the existing panel:
        // hiding the content here makes the whole dialog blank out for a frame
        // and reads as a flash. Only the very first load shows the loading row.
        if (!usageTelemetryState.data) {
          if (usageTelemetryEmpty) usageTelemetryEmpty.classList.add('hidden');
          if (usageTelemetryContent) usageTelemetryContent.classList.add('hidden');
          if (usageTelemetryLoading) usageTelemetryLoading.classList.remove('hidden');
        }
        vscode.postMessage({
          type: 'getUsageTelemetry',
          requestId: usageTelemetryState.requestId,
          range: usageTelemetryState.range
        });
      }

      function onUsageTelemetryMessage(message) {
        if (!usageTelemetryOverlay || usageTelemetryOverlay.classList.contains('hidden')) {
          usageTelemetryState.requestId = '';
          return;
        }
        if (!message || message.requestId !== usageTelemetryState.requestId) return;
        // One request can answer twice: a cached paint, then the settled scan.
        // Keep the request open until the final message so the scan result is
        // applied instead of being dropped as a stale request.
        var settled = message.refreshing !== true;
        if (settled) usageTelemetryState.requestId = '';
        if (message.error) {
          if (usageTelemetryLoading) usageTelemetryLoading.classList.add('hidden');
          usageTelemetryState.data = null;
          if (usageTelemetryContent) usageTelemetryContent.classList.add('hidden');
          if (usageTelemetryEmpty) usageTelemetryEmpty.classList.add('hidden');
          if (usageTelemetryNotice) {
            usageTelemetryNotice.textContent = t('usageTelemetryError', { message: String(message.error) });
            usageTelemetryNotice.classList.remove('hidden');
          }
          if (usageTelemetryAttemptsNotice) {
            usageTelemetryAttemptsNotice.textContent = '';
            usageTelemetryAttemptsNotice.classList.add('hidden');
          }
          return;
        }
        var data = message.data || null;
        if (data && data.range && data.range !== usageTelemetryState.range) return;
        if (!data) {
          // A settled answer with nothing to show (e.g. a throttled cold cache)
          // must drop the loading row and fall back to the existing empty state.
          if (settled) {
            if (usageTelemetryLoading) usageTelemetryLoading.classList.add('hidden');
            usageTelemetryState.data = null;
            usageTelemetryRender();
          }
          return;
        }
        if (usageTelemetryLoading) usageTelemetryLoading.classList.add('hidden');
        usageTelemetryState.data = data;
        usageTelemetryRender();
      }

`.slice(1)
};

export const usageTelemetryOpenFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.open',
  source: `
      function showUsageTelemetryDialog() {
        if (!usageTelemetryOverlay) { return; }
        usageTelemetryState.returnFocus = document.activeElement;
        usageTelemetryOverlay.classList.remove('hidden');
        usageTelemetryState.data = null;
        usageTelemetryRenderRangeButtons();
        usageTelemetryRenderMetricButtons();
        usageTelemetryRenderTrendSections();
        usageTelemetryRequest();
      }

`.slice(1)
};

export const usageTelemetryCloseFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.close',
  source: `
      function hideUsageTelemetryDialog() {
        if (!usageTelemetryOverlay) { return; }
        usageTelemetryOverlay.classList.add('hidden');
        usageTelemetryState.requestId = '';
        usageTelemetryState.data = null;
        if (usageTelemetryNotice) {
          usageTelemetryNotice.textContent = '';
          usageTelemetryNotice.classList.add('hidden');
        }
        if (usageTelemetryAttemptsNotice) {
          usageTelemetryAttemptsNotice.textContent = '';
          usageTelemetryAttemptsNotice.classList.add('hidden');
        }
        if (usageTelemetryLoading) usageTelemetryLoading.classList.add('hidden');
        if (usageTelemetryContent) usageTelemetryContent.classList.add('hidden');
        if (usageTelemetryEmpty) usageTelemetryEmpty.classList.add('hidden');
        var focusTarget = usageTelemetryState.returnFocus;
        usageTelemetryState.returnFocus = null;
        if (focusTarget && focusTarget.isConnected && !focusTarget.closest('.hidden') && focusTarget.focus) {
          focusTarget.focus();
        } else {
          promptInput.focus();
        }
      }

`.slice(1)
};

export const usageTelemetryBindingsFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.bindings',
  source: `
      if (usageTelemetryRangeGroup) {
        usageTelemetryRangeGroup.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var button = target ? target.closest('button[data-usage-telemetry-range]') : null;
          if (!button) return;
          var range = button.getAttribute('data-usage-telemetry-range') || '7d';
          if (range === usageTelemetryState.range) return;
          usageTelemetryState.range = range;
          usageTelemetryRenderRangeButtons();
          usageTelemetryRequest();
        });
      }

      if (usageTelemetryDailyMetrics) {
        usageTelemetryDailyMetrics.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var button = target ? target.closest('button[data-usage-telemetry-metric]') : null;
          if (!button) return;
          var metric = button.getAttribute('data-usage-telemetry-metric') || 'tokens';
          if (metric !== 'tokens' && metric !== 'sessions') metric = 'tokens';
          if (metric === usageTelemetryState.metric) return;
          usageTelemetryState.metric = metric;
          usageTelemetryRenderMetricButtons();
          if (usageTelemetryState.data) usageTelemetryRenderDaily(usageTelemetryState.data);
        });
      }

      if (usageTelemetryCloseBtn) {
        usageTelemetryCloseBtn.addEventListener('click', function() {
          hideUsageTelemetryDialog();
        });
      }

`.slice(1)
};

export const usageTelemetryOverlayBindingsFragment: WebviewFragment = {
  id: 'dialogs.usage-telemetry.overlay-bindings',
  source: `
      if (usageTelemetryOverlay) {
        usageTelemetryOverlay.addEventListener('click', function(event) {
          if (event.target === usageTelemetryOverlay) hideUsageTelemetryDialog();
        });
        usageTelemetryOverlay.addEventListener('keydown', function(event) {
          if (event.key === 'Escape') {
            event.preventDefault();
            hideUsageTelemetryDialog();
          }
        });
      }

`.slice(1)
};
