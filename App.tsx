import React, { useState, useCallback, useMemo, useEffect } from 'react';
import TaskContainerScreen from './components/TaskContainerScreen';
import DashboardScreen from './components/DashboardScreen';
import SalesScreen from './components/SalesScreen';
import BatchManagementScreen from './components/BatchManagementScreen';
import TeamManagementScreen from './components/TeamManagementScreen';
import WorkerScreen from './components/WorkerScreen';
import SettingsScreen from './components/SettingsScreen';
import { FarmManagementScreen } from './components/FarmManagementScreen';
import AnalyticsScreen from './components/AnalyticsScreen';
import LoginScreen from './components/LoginScreen';
import OnboardingWizard from './components/OnboardingWizard';
import BusinessScreen from './components/BusinessScreen';
import InventoryScreen from './components/InventoryScreen';
import HealthScheduleScreen from './components/HealthScheduleScreen';
import TaskManagementScreen from './components/TaskManagementScreen';
import ResetPasswordScreen from './components/ResetPasswordScreen';
import ExpensesScreen from './components/ExpensesScreen';
import LogHistoryScreen from './components/LogHistoryScreen';
import PrivacyPolicyScreen from './components/PrivacyPolicyScreen';
import TermsAndConditionsScreen from './components/TermsAndConditionsScreen';
import { GridIcon, ClipboardListIcon, WalletIcon, PlusIcon, TaskIcon, WarningIcon, CalculatorIcon } from './components/icons';
import { SettingsIcon } from './components/CustomIcons';
import { FarmProvider, useFarm, Sector, Batch, Farm } from './contexts/FarmContext';
import { TaskProvider } from './contexts/TaskContext';
import { BusinessProvider } from './contexts/BusinessContext';
import { SalesProvider } from './contexts/SalesContext';
import { TeamProvider } from './contexts/TeamContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ActivityProvider } from './contexts/ActivityContext';
import { ActionsProvider } from './contexts/ActionsContext';
import { UIProvider, useUI } from './contexts/UIContext';
import ActionsScreen from './components/ActionsScreen';
import CalculatorScreen from './components/CalculatorScreen';
import { BRAND } from './config/brand';

export type Screen = 'dashboard' | 'log' | 'tasks' | 'actions' | 'calculator' | 'sales' | 'batches' | 'settings' | 'team' | 'farms' | 'analytics' | 'business' | 'inventory' | 'health_schedules' | 'expenses' | 'log_history' | 'privacy_policy' | 'terms_and_conditions';
export type Theme = 'light' | 'dark' | 'system';

const AppContent: React.FC<{ theme: Theme; setTheme: (t: Theme) => void }> = ({ theme, setTheme }) => {
  const { farms, workerFarms, canSeeAnyMoney, batches, updateBatch, addBatch, deleteBatch, updateFarm, addFarm, deleteFarm, loading: farmLoading, error: loadError, refreshData } = useFarm();
  const { signOut } = useAuth();
  const { isBottomNavVisible } = useUI();
  const [currentScreen, setCurrentScreen] = useState<Screen>('dashboard');
  const [screenParams, setScreenParams] = useState<Record<string, any>>({});
  const [isSalesModalOpen, setIsSalesModalOpen] = useState(false);
  const [isNewBatchModalOpen, setIsNewBatchModalOpen] = useState(false);
  const [activeSector, setActiveSector] = useState<Sector>('Layer');
  const [selectedScope, setSelectedScope] = useState("");
  const [onboardingComplete, setOnboardingComplete] = useState(false);
  const [inOnboarding, setInOnboarding] = useState(false);
  const [workerView, setWorkerView] = useState(false);


  // Initialize selectedScope if not set and farms exist
  useEffect(() => {
    if (selectedScope === "" && farms.length > 0) {
      setSelectedScope(`All ${activeSector} Farms`);
    }
  }, [farms, activeSector, selectedScope]);

  const selectedBatch = useMemo(() => {
    if (!selectedScope.includes(' - ')) return null;
    const [farmName, batchName] = selectedScope.split(' - ');
    const batch = batches.find(b => b.farm === farmName && b.name === batchName);
    return batch?.sector === activeSector ? batch : null;
  }, [selectedScope, batches, activeSector]);

  const selectedFarm = useMemo(() => {
    if (selectedScope.startsWith('All') || !selectedScope) return null;
    const farmName = selectedScope.split(' - ')[0];
    return farms.find(f => f.name === farmName) || null;
  }, [selectedScope, farms]);

  const navigateTo = useCallback((screen: Screen, params?: Record<string, any>) => {
    setCurrentScreen(screen);
    setScreenParams(params || {});
    // Scroll to top when navigating to a new screen
    window.scrollTo(0, 0);
  }, []);

  const handleFabClick = () => {
    switch (currentScreen) {
      case 'batches':
        setIsNewBatchModalOpen(true);
        break;
      case 'sales':
        setIsSalesModalOpen(true);
        break;
      case 'log_history':
        navigateTo('tasks');
        break;
      default:
        navigateTo('log');
        break;
    }
  };

  const handleLogout = async () => {
    try {
      await signOut();
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  // ONBOARDING GATE: Show wizard after login if the user has no farm or no batch.
  // Once shown, the wizard stays mounted until it completes or is skipped. Otherwise
  // the data refresh after "create farm" (farmLoading=true) unmounts it and it
  // restarts at step 1 every time.
  const hasNoFarmOrBatch = farms.length === 0 || batches.length === 0;
  const onlyWorker = farms.length === 0 && workerFarms.length > 0;
  const needsOnboarding = !farmLoading && hasNoFarmOrBatch && !onlyWorker && !loadError;
  useEffect(() => {
    if (needsOnboarding) setInOnboarding(true);
  }, [needsOnboarding]);
  // Farm workers get one simple screen: today's numbers and their own entries
  if (workerFarms.length > 0 && (onlyWorker || workerView)) {
    return <WorkerScreen farms={workerFarms} onLogout={handleLogout} onBack={onlyWorker ? undefined : () => setWorkerView(false)} />;
  }
  if (!onboardingComplete && (inOnboarding || needsOnboarding)) {
    return (
      <OnboardingWizard 
        onComplete={() => {
          setOnboardingComplete(true);
          refreshData();
        }} 
        onSkip={() => {
          setOnboardingComplete(true);
        }} 
      />
    );
  }

  const renderScreen = () => {
    // Money screens stay closed to managers without the money switch
    const screen = !canSeeAnyMoney && (currentScreen === 'sales' || currentScreen === 'expenses') ? 'business' : currentScreen;
    switch (screen) {
      case 'dashboard':
        return <DashboardScreen
          onNavigate={navigateTo}
          selectedScope={selectedScope}
          onScopeChange={setSelectedScope}
          activeSector={activeSector}
          onSectorChange={setActiveSector}
          theme={theme}
        />;
      case 'tasks':
        return <TaskContainerScreen
          onNavigate={navigateTo}
          farm={selectedFarm}
          batch={selectedBatch}
          activeSector={activeSector}
        />;
      // case 'log': // Merged into 'tasks'
      //   switch (activeSector) {
      //     case 'Broiler':
      //       return <BroilerLogScreen onNavigate={navigateTo} farm={selectedFarm} batch={selectedBatch} />;
      //     case 'Fish':
      //       return <FishLogScreen onNavigate={navigateTo} farm={selectedFarm} batch={selectedBatch} />;
      //     case 'Layer':
      //     default:
      //       return <DailyLogScreen onNavigate={navigateTo} farm={selectedFarm} batch={selectedBatch} activeSector={activeSector} />;
      //   }
      case 'analytics': // Still accessible from Home
        return <AnalyticsScreen
          onNavigate={navigateTo}
          farms={farms}
          batches={batches}
          activeSector={activeSector}
          onSectorChange={setActiveSector}
          theme={theme}
        />;
      case 'business':
        return <BusinessScreen onNavigate={navigateTo} />;
      case 'inventory':
        return <InventoryScreen onNavigate={navigateTo} />;
      case 'sales':
        return <SalesScreen
          onNavigate={navigateTo}
          isModalOpen={isSalesModalOpen}
          setIsModalOpen={setIsSalesModalOpen}
          activeSector={activeSector}
        />;
      case 'batches':
        return <BatchManagementScreen
          onNavigate={navigateTo}
          isModalOpen={isNewBatchModalOpen}
          setIsModalOpen={setIsNewBatchModalOpen}
          farms={farms}
          batches={batches}
          onSaveBatch={async (b: any) => { if ('id' in b) { await updateBatch(b); } else { await addBatch(b); } }}
          onDeleteBatch={(id: any) => deleteBatch(String(id))}
          activeSector={activeSector}
        />;
      case 'settings':
        return <SettingsScreen onNavigate={navigateTo} onLogout={handleLogout} currentTheme={theme} onThemeChange={setTheme} onWorkerView={workerFarms.length > 0 ? () => setWorkerView(true) : undefined} />;
      case 'team':
        return <TeamManagementScreen onNavigate={navigateTo} />;
      case 'farms':
        return <FarmManagementScreen
          onNavigate={navigateTo}
          farms={farms}
          batches={batches}
          onSaveFarm={(f: any) => 'id' in f ? updateFarm(f) : addFarm(f)}
          onDeleteFarm={(id: any) => deleteFarm(String(id))}
        />;
      case 'health_schedules':
        return <HealthScheduleScreen onNavigate={navigateTo} />;
      case 'expenses':
        return <ExpensesScreen onNavigate={navigateTo} />;
      case 'log_history':
        return <LogHistoryScreen onNavigate={navigateTo} />;
      case 'actions':
        return <ActionsScreen onNavigate={navigateTo} />;
      case 'calculator':
        return <CalculatorScreen onNavigate={navigateTo} />;
      case 'privacy_policy':
        return <PrivacyPolicyScreen onNavigate={navigateTo} />;
      case 'terms_and_conditions':
        return <TermsAndConditionsScreen onNavigate={navigateTo} />;
      default:
        return <DashboardScreen
          onNavigate={navigateTo}
          selectedScope={selectedScope}
          onScopeChange={setSelectedScope}
          activeSector={activeSector}
          onSectorChange={setActiveSector}
          theme={theme}
        />;
    }
  }

  const screensWithoutFab: Screen[] = ['dashboard', 'team', 'farms', 'log', 'inventory', 'health_schedules', 'tasks', 'sales', 'business', 'batches', 'analytics', 'actions', 'calculator', 'privacy_policy', 'terms_and_conditions', 'expenses'];
  const showFab = !screensWithoutFab.includes(currentScreen) && farms.length > 0;

  return (
    <div className="antialiased font-sans text-text-primary">
      <div className="lg:max-w-screen-xl lg:mx-auto lg:my-4 lg:shadow-2xl lg:shadow-slate-300/20 dark:lg:shadow-black/20 lg:rounded-3xl lg:overflow-hidden lg:border lg:border-border">
        <div className="lg:flex min-h-screen lg:min-h-0 bg-background">
          <aside className="hidden lg:flex lg:flex-col lg:w-60 xl:w-64 bg-card p-4 border-r border-border flex-shrink-0">
            <div className="text-3xl font-bold text-primary mb-10 px-2">{BRAND.name}</div>
            <nav className="flex-grow space-y-2">
              <SidebarNavItem icon={GridIcon} label="Dashboard" screen="dashboard" currentScreen={currentScreen} onNavigate={navigateTo} />
              <SidebarNavItem icon={ClipboardListIcon} label="Log & Tasks" screen="tasks" currentScreen={currentScreen} onNavigate={navigateTo} />
              <SidebarNavItem icon={SettingsIcon} label="Settings" screen="settings" currentScreen={currentScreen} onNavigate={navigateTo} />
            </nav>
            <div className="mt-auto">
              <button onClick={handleLogout} className="w-full text-left p-3 rounded-lg text-sm text-text-secondary hover:bg-muted hover:text-text-primary">Log Out</button>
            </div>
          </aside>

          <div className="flex-grow relative">

            <main className="pb-24 lg:pb-4">
              <div key={currentScreen} className="animate-fade-in">
                {renderScreen()}
              </div>
            </main>

            {showFab && (
              <button
                onClick={handleFabClick}
                className="fixed bottom-24 right-6 bg-primary text-white w-16 h-16 rounded-2xl shadow-lg flex items-center justify-center transform hover:scale-105 transition-transform z-20 lg:hidden"
                aria-label="Quick Add"
              >
                <PlusIcon className="w-8 h-8" />
              </button>
            )}

            <nav className={`fixed bottom-0 left-0 right-0 bg-card border-t border-border flex justify-around z-50 lg:hidden transition-transform duration-200 ${isBottomNavVisible ? 'translate-y-0' : 'translate-y-full'}`}>
              <BottomNavItem icon={GridIcon} label="Home" screen="dashboard" currentScreen={currentScreen} onNavigate={navigateTo} />
              <BottomNavItem icon={ClipboardListIcon} label="Log" screen="tasks" currentScreen={currentScreen} onNavigate={navigateTo} />
              <BottomNavItem icon={SettingsIcon} label="Settings" screen="settings" currentScreen={currentScreen} onNavigate={navigateTo} />
            </nav>
          </div>
        </div>
      </div>
    </div>
  );
};

const App: React.FC = () => {
  const [theme, setTheme] = useState<Theme>(() => {
    if (typeof window !== 'undefined') {
      return (localStorage.getItem('homefarm-theme') as Theme) || 'light';
    }
    return 'light';
  });

  // Apply theme to HTML element
  useEffect(() => {
    const applyTheme = () => {
      const root = window.document.documentElement;
      const isDark =
        theme === 'dark' ||
        (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

      if (isDark) {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
    };

    applyTheme();
    localStorage.setItem('homefarm-theme', theme);

    // Listen for system theme changes when in 'system' mode
    if (theme === 'system') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const handleChange = () => applyTheme();
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
  }, [theme]);

  return (
    <AuthProvider>
      <AuthenticatedApp theme={theme} setTheme={setTheme} />
    </AuthProvider>
  );
};

// Separate component to use auth context
const AuthenticatedApp: React.FC<{ theme: Theme; setTheme: (t: Theme) => void }> = ({ theme, setTheme }) => {
  const { user, loading } = useAuth();
  const [showResetPassword, setShowResetPassword] = useState(
    window.location.pathname.includes('reset-password')
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
      </div>
    );
  }

  // Show reset password screen if URL contains reset-password and user is authenticated via magic link
  if (showResetPassword && user) {
    return <ResetPasswordScreen onComplete={() => setShowResetPassword(false)} />;
  }

  if (!user) {
    return <LoginScreen />;
  }

  return (
    <FarmProvider>
      <TaskProvider>
        <BusinessProvider>
          <SalesProvider>
            <TeamProvider>
              <ActivityProvider>
                <ActionsProvider>
                  <UIProvider>
                    <AppContent theme={theme} setTheme={setTheme} />
                  </UIProvider>
                </ActionsProvider>
              </ActivityProvider>
            </TeamProvider>
          </SalesProvider>
        </BusinessProvider>
      </TaskProvider>
    </FarmProvider>
  );
};

interface NavItemProps {
  icon: React.FC<{ className?: string; isActive?: boolean }>;
  label: string;
  screen: Screen;
  currentScreen: Screen;
  onNavigate: (screen: Screen) => void;
}

const BottomNavItem: React.FC<NavItemProps> = ({ icon: Icon, label, screen, currentScreen, onNavigate }) => {
  const isActive = currentScreen === screen ||
    (screen === 'dashboard' && currentScreen === 'analytics') ||
    (screen === 'tasks' && currentScreen === 'log_history') ||
    (screen === 'business' && (currentScreen === 'sales' || currentScreen === 'inventory')) ||
    (screen === 'settings' && (currentScreen === 'team' || currentScreen === 'farms' || currentScreen === 'batches' || currentScreen === 'health_schedules'));

  return (
    <button onClick={() => onNavigate(screen)} className={`flex flex-col items-center justify-center p-3 w-full transition-colors ${isActive ? 'text-primary' : 'text-text-secondary hover:text-primary'}`}>
      <Icon className="w-6 h-6 mb-1" isActive={isActive} />
      <span className={`text-xs font-medium`}>{label}</span>
    </button>
  )
}

const SidebarNavItem: React.FC<NavItemProps> = ({ icon: Icon, label, screen, currentScreen, onNavigate }) => {
  const isActive = currentScreen === screen ||
    (screen === 'dashboard' && currentScreen === 'analytics') ||
    (screen === 'tasks' && currentScreen === 'log_history') ||
    (screen === 'business' && (currentScreen === 'sales' || currentScreen === 'inventory')) ||
    (screen === 'settings' && (currentScreen === 'team' || currentScreen === 'farms' || currentScreen === 'batches' || currentScreen === 'health_schedules'));

  return (
    <button onClick={() => onNavigate(screen)} className={`w-full flex items-center space-x-4 p-3 rounded-xl transition-colors ${isActive ? 'bg-primary/10 text-primary font-bold' : 'text-text-secondary hover:bg-muted hover:text-text-primary'}`}>
      <Icon className="w-6 h-6 flex-shrink-0" isActive={isActive} />
      <span className="text-base">{label}</span>
    </button>
  );
};

export default App;
